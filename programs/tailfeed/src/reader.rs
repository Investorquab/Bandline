//! For programs that read a Tailfeed feed. Each consumer brings its own
//! policy; the feed itself only records what was signed and when.
//!
//! ```ignore
//! let policy = Policy { max_age_secs: 120, min_reserve_usd: 25_000, max_band_bps: 1_000 };
//! let view = tailfeed::reader::check(&ctx.accounts.feed, Clock::get()?.unix_timestamp, &policy)
//!     .map_err(|r| error!(MyError::from(r)))?;
//! ```

use crate::{math::to_e18, state::Feed};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Oldest acceptable price, measured from the time CoinGecko was read.
    pub max_age_secs: i64,
    /// Smallest pool reserve, in whole USD, worth lending against.
    pub min_reserve_usd: u64,
    /// Widest confidence band accepted, in basis points.
    pub max_band_bps: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    NeverPosted,
    Stale { age_secs: i64 },
    ThinLiquidity { reserve_usd: u64 },
    BandTooWide { band_bps: u32 },
    BadPrice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceView {
    /// Prices scaled to 18 decimals (USD).
    pub low_e18: u128,
    pub mid_e18: u128,
    pub high_e18: u128,
    pub band_bps: u32,
    pub reserve_usd: u64,
    pub age_secs: i64,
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
    let mid = to_e18(feed.price, feed.expo).ok_or(Refusal::BadPrice)?;
    let half = mid
        .checked_mul(feed.band_bps as u128)
        .ok_or(Refusal::BadPrice)?
        / 10_000;
    Ok(PriceView {
        low_e18: mid - half,
        mid_e18: mid,
        high_e18: mid + half,
        band_bps: feed.band_bps,
        reserve_usd,
        age_secs,
    })
}
