//! Tailvault: a demo consumer of Tailfeed. It answers one question, "would
//! this loan be allowed against this collateral right now?", using the feed
//! and its own policy. It holds no funds and moves none.

pub mod constants;
pub mod error;

use anchor_lang::prelude::*;
use tailfeed::{
    reader::{self, Policy},
    Feed, FEED_SEED,
};

use crate::{constants::*, error::VaultError};

declare_id!("HsVpEFnPXMgwfWZDsEsgkcjgUD8dWswZ1bMtpbEVF14x");

#[program]
pub mod tailvault {
    use super::*;

    /// `collateral_amount` is in the token's base units. Succeeds and emits
    /// `BorrowAllowed` when the loan fits; fails with a `VaultError` that
    /// names the reason when it doesn't.
    pub fn check_borrow(
        ctx: Context<CheckBorrow>,
        collateral_amount: u64,
        collateral_decimals: u8,
        borrow_usd_cents: u64,
    ) -> Result<()> {
        let feed = &ctx.accounts.feed;
        let now = Clock::get()?.unix_timestamp;
        let policy = Policy {
            max_age_secs: MAX_PRICE_AGE_SECS,
            min_reserve_usd: MIN_RESERVE_USD,
            max_band_bps: MAX_BAND_BPS,
        };
        let view = reader::check(feed, now, &policy).map_err(|r| {
            msg!("tailvault: refused, {:?}", r);
            error!(VaultError::from(r))
        })?;

        let value_cents =
            collateral_value_cents(collateral_amount, collateral_decimals, view.low_e18)
                .ok_or_else(|| error!(VaultError::MathOverflow))?;
        let max_cents = value_cents * LTV_BPS / 10_000;
        msg!(
            "tailvault: collateral worth {} cents at the low edge, limit {} cents, asked {}",
            value_cents,
            max_cents,
            borrow_usd_cents
        );
        require!(
            borrow_usd_cents as u128 <= max_cents,
            VaultError::BorrowTooLarge
        );

        emit!(BorrowAllowed {
            mint: feed.mint,
            collateral_amount,
            borrow_usd_cents,
            max_borrow_usd_cents: max_cents.min(u64::MAX as u128) as u64,
            price_age_secs: view.age_secs,
            band_bps: view.band_bps,
        });
        Ok(())
    }
}

/// Value in USD cents of `amount` base units at `price_e18` USD per token.
pub fn collateral_value_cents(amount: u64, decimals: u8, price_e18: u128) -> Option<u128> {
    // cents = amount * price_e18 * 100 / 10^(decimals + 18)
    let scale = 10u128.checked_pow(decimals as u32)?;
    let per_unit = (amount as u128).checked_mul(price_e18)?;
    Some(per_unit / scale / 10_000_000_000_000_000)
}

#[derive(Accounts)]
pub struct CheckBorrow<'info> {
    /// Owned by Tailfeed (checked by `Account`) and at the feed address for its mint.
    #[account(seeds = [FEED_SEED, feed.mint.as_ref()], bump = feed.bump, seeds::program = tailfeed::ID)]
    pub feed: Account<'info, Feed>,
}

#[event]
pub struct BorrowAllowed {
    pub mint: Pubkey,
    pub collateral_amount: u64,
    pub borrow_usd_cents: u64,
    pub max_borrow_usd_cents: u64,
    pub price_age_secs: i64,
    pub band_bps: u32,
}

#[cfg(test)]
mod tests {
    use super::collateral_value_cents;

    #[test]
    fn values_collateral() {
        // 1,000 tokens with 6 decimals at $0.04127 = $41.27
        let price_e18 = 41_270_000_000_000_000u128;
        assert_eq!(
            collateral_value_cents(1_000_000_000, 6, price_e18),
            Some(4_127)
        );
        // 9 decimals, 2.5 tokens at $2
        assert_eq!(
            collateral_value_cents(2_500_000_000, 9, 2_000_000_000_000_000_000),
            Some(500)
        );
    }
}
