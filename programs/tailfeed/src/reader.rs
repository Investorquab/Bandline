//! For programs that read a Tailfeed feed. Each consumer brings its own
//! policy; the feed itself only records what was signed and when.
//!
//! ```ignore
//! let policy = Policy {
//!     max_age_secs: 120,
//!     min_reserve_usd: 25_000,
//!     max_band_bps: 1_500,
//!     max_ema_gap_bps: 2_000,
//!     refuse_risk: risk::MINT_AUTHORITY | risk::FREEZE_AUTHORITY | risk::HONEYPOT,
//! };
//! let view = tailfeed::reader::check(&ctx.accounts.feed, Clock::get()?.unix_timestamp, &policy)
//!     .map_err(|r| error!(MyError::from(r)))?;
//! // What the collateral would fetch if sold into the pool, at the cautious price.
//! let cents = view.exit_value_cents(amount, view.cautious_low_e18()).ok_or(error!(MyError::Overflow))?;
//! ```

use crate::{
    math::{exit_value_cents, move_bps, to_e18},
    state::Feed,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Oldest acceptable price, measured from the time CoinGecko was read.
    pub max_age_secs: i64,
    /// Smallest pool reserve, in whole USD, worth lending against.
    pub min_reserve_usd: u64,
    /// Widest confidence band accepted, in basis points.
    pub max_band_bps: u32,
    /// Largest gap between the price and its moving average, in basis
    /// points. A wider gap means the price just moved fast, which is when a
    /// thin pool is easiest to push.
    pub max_ema_gap_bps: u32,
    /// Risk flags (see `risk`) that make the token unusable for this reader.
    pub refuse_risk: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    NeverPosted,
    Stale { age_secs: i64 },
    ThinLiquidity { reserve_usd: u64 },
    BandTooWide { band_bps: u32 },
    MovingFast { gap_bps: u64 },
    TokenRisk { flags: u8 },
    BadPrice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceView {
    /// Prices scaled to 18 decimals (USD).
    pub low_e18: u128,
    pub mid_e18: u128,
    pub high_e18: u128,
    /// The feed's moving average and the same band around it.
    pub ema_low_e18: u128,
    pub ema_e18: u128,
    pub ema_high_e18: u128,
    /// Gap between the price and its average, in basis points of the average.
    pub ema_gap_bps: u64,
    pub band_bps: u32,
    pub reserve_usd: u64,
    pub reserve_usd_cents: u64,
    pub age_secs: i64,
    /// Token decimals, signed with the price.
    pub decimals: u8,
    pub risk_flags: u8,
}

impl PriceView {
    /// USD cents that `amount` base units are worth at `price_e18`.
    /// `None` on overflow.
    pub fn value_cents(&self, amount: u64, price_e18: u128) -> Option<u128> {
        let scale = 10u128.checked_pow(self.decimals as u32)?;
        // cents = amount * price_e18 * 100 / 10^(decimals + 18)
        Some((amount as u128).checked_mul(price_e18)? / scale / 10_000_000_000_000_000)
    }

    /// The lower of the band's low edge and the average's low edge: the
    /// price to value collateral at. A pool pushed up in the last minutes
    /// lifts the price but not yet the average.
    pub fn cautious_low_e18(&self) -> u128 {
        self.low_e18.min(self.ema_low_e18)
    }

    /// The higher of the two high edges: the price to value debt at.
    pub fn cautious_high_e18(&self) -> u128 {
        self.high_e18.max(self.ema_high_e18)
    }

    /// What selling `amount` base units into the pool would return, in USD
    /// cents, at `price_e18`, with the feed's signed reserve as a
    /// constant-product pool. A large position is worth less per token than
    /// a small one, and never more than the pool's other side.
    pub fn exit_value_cents(&self, amount: u64, price_e18: u128) -> Option<u128> {
        Some(exit_value_cents(
            self.value_cents(amount, price_e18)?,
            self.reserve_usd_cents,
        ))
    }
}

fn band(mid: u128, band_bps: u32) -> Option<(u128, u128)> {
    let half = mid.checked_mul(band_bps as u128)? / 10_000;
    Some((mid - half, mid.checked_add(half)?))
}

pub fn check(feed: &Feed, now: i64, policy: &Policy) -> Result<PriceView, Refusal> {
    if feed.updates == 0 {
        return Err(Refusal::NeverPosted);
    }
    let age_secs = now.saturating_sub(feed.observed_ts).max(0);
    if age_secs > policy.max_age_secs {
        return Err(Refusal::Stale { age_secs });
    }
    let reserve_usd = feed.reserve_usd_cents / 100;
    if reserve_usd < policy.min_reserve_usd {
        return Err(Refusal::ThinLiquidity { reserve_usd });
    }
    if feed.band_bps > policy.max_band_bps {
        return Err(Refusal::BandTooWide {
            band_bps: feed.band_bps,
        });
    }
    let flags = feed.risk_flags & policy.refuse_risk;
    if flags != 0 {
        return Err(Refusal::TokenRisk { flags });
    }
    let mid = to_e18(feed.price, feed.expo).ok_or(Refusal::BadPrice)?;
    // A feed written before the average existed starts it at the price.
    let ema = if feed.ema_e18 == 0 { mid } else { feed.ema_e18 };
    let gap_bps = move_bps(ema, mid);
    if gap_bps > policy.max_ema_gap_bps as u64 {
        return Err(Refusal::MovingFast { gap_bps });
    }
    let (low, high) = band(mid, feed.band_bps).ok_or(Refusal::BadPrice)?;
    let (ema_low, ema_high) = band(ema, feed.band_bps).ok_or(Refusal::BadPrice)?;
    Ok(PriceView {
        low_e18: low,
        mid_e18: mid,
        high_e18: high,
        ema_low_e18: ema_low,
        ema_e18: ema,
        ema_high_e18: ema_high,
        ema_gap_bps: gap_bps,
        band_bps: feed.band_bps,
        reserve_usd,
        reserve_usd_cents: feed.reserve_usd_cents,
        age_secs,
        decimals: feed.decimals,
        risk_flags: feed.risk_flags,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::risk;
    use anchor_lang::prelude::Pubkey;

    fn view(decimals: u8) -> PriceView {
        PriceView {
            low_e18: 0,
            mid_e18: 0,
            high_e18: 0,
            ema_low_e18: 0,
            ema_e18: 0,
            ema_high_e18: 0,
            ema_gap_bps: 0,
            band_bps: 0,
            reserve_usd: 0,
            reserve_usd_cents: 100_000_000,
            age_secs: 0,
            decimals,
            risk_flags: 0,
        }
    }

    fn feed(price: u64, ema_e18: u128, flags: u8) -> Feed {
        Feed {
            mint: Pubkey::default(),
            price,
            expo: -2,
            band_bps: 100,
            reserve_usd_cents: 100_000_000,
            volume_24h_usd_cents: 0,
            last_trade_ts: 0,
            observed_ts: 1_000,
            posted_ts: 1_000,
            posted_slot: 1,
            updates: 1,
            decimals: 6,
            risk_flags: flags,
            ema_e18,
            bump: 0,
        }
    }

    const POLICY: Policy = Policy {
        max_age_secs: 120,
        min_reserve_usd: 25_000,
        max_band_bps: 1_500,
        max_ema_gap_bps: 2_000,
        refuse_risk: risk::MINT_AUTHORITY | risk::FREEZE_AUTHORITY | risk::HONEYPOT,
    };
    const ONE: u128 = 1_000_000_000_000_000_000;

    #[test]
    fn values_base_units() {
        // 1,000 tokens with 6 decimals at $0.04127 = $41.27
        assert_eq!(
            view(6).value_cents(1_000_000_000, 41_270_000_000_000_000),
            Some(4_127)
        );
        // 2.5 tokens with 9 decimals at $2
        assert_eq!(
            view(9).value_cents(2_500_000_000, 2_000_000_000_000_000_000),
            Some(500)
        );
        assert_eq!(view(18).value_cents(u64::MAX, u128::MAX), None);
    }

    #[test]
    fn values_an_exit_below_the_quoted_value() {
        // $1M pool. 1,000 tokens at $1 sell for about $998; 1M tokens
        // ($1M at the quote) for $333,333.33, a third of the quoted value.
        let v = view(6);
        assert_eq!(v.exit_value_cents(1_000_000_000, ONE), Some(99_800));
        assert_eq!(v.exit_value_cents(1_000_000_000_000, ONE), Some(33_333_333));
    }

    #[test]
    fn uses_the_lower_of_price_and_average() {
        // Price $1.30, average $1.00, band 1%.
        let lax = Policy {
            max_ema_gap_bps: 5_000,
            ..POLICY
        };
        let v = check(&feed(130, ONE, 0), 1_000, &lax).unwrap();
        assert_eq!(v.ema_gap_bps, 3_000);
        assert_eq!(v.cautious_low_e18(), ONE * 99 / 100);
        assert_eq!(v.cautious_high_e18(), 130 * ONE / 100 * 101 / 100);
    }

    #[test]
    fn refuses_a_price_far_from_its_average() {
        let strict = Policy {
            max_ema_gap_bps: 2_500,
            ..POLICY
        };
        assert!(matches!(
            check(&feed(130, ONE, 0), 1_000, &strict),
            Err(Refusal::MovingFast { .. })
        ));
        assert!(check(&feed(120, ONE, 0), 1_000, &strict).is_ok());
    }

    #[test]
    fn refuses_flagged_tokens_only_for_the_flags_asked() {
        assert_eq!(
            check(&feed(100, ONE, risk::FREEZE_AUTHORITY), 1_000, &POLICY),
            Err(Refusal::TokenRisk {
                flags: risk::FREEZE_AUTHORITY
            })
        );
        // Unknown is not refused by this policy.
        assert!(check(
            &feed(100, ONE, risk::MINT_AUTHORITY_UNKNOWN),
            1_000,
            &POLICY
        )
        .is_ok());
        let lax = Policy {
            refuse_risk: 0,
            ..POLICY
        };
        assert!(check(&feed(100, ONE, risk::FREEZE_AUTHORITY), 1_000, &lax).is_ok());
    }

    #[test]
    fn starts_the_average_at_the_price_on_old_feeds() {
        let v = check(&feed(100, 0, 0), 1_000, &POLICY).unwrap();
        assert_eq!(v.ema_e18, ONE);
        assert_eq!(v.ema_gap_bps, 0);
    }
}
