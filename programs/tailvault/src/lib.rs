//! Tailvault: a demo consumer of Tailfeed. It answers one question, "would
//! this loan be allowed against this collateral right now?", using the feed
//! and its own policy. It holds no funds and moves none.
//!
//! Collateral is valued at what selling all of it into the token's pool
//! would return, at the lower of the price band and the moving average's
//! band. So a position worth $1M at the quoted price, in a pool holding
//! $1M, counts as about $333K, and a pool pushed up in the last minutes
//! doesn't raise the limit until the average catches up.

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

    /// `collateral_amount` is in the token's base units; the decimals come
    /// from the feed, signed with the price, never from the caller. Succeeds
    /// and emits `BorrowAllowed` when the loan fits; fails with a
    /// `VaultError` that names the reason when it doesn't.
    pub fn check_borrow(
        ctx: Context<CheckBorrow>,
        collateral_amount: u64,
        borrow_usd_cents: u64,
    ) -> Result<()> {
        let feed = &ctx.accounts.feed;
        let now = Clock::get()?.unix_timestamp;
        let policy = Policy {
            max_age_secs: MAX_PRICE_AGE_SECS,
            min_reserve_usd: MIN_RESERVE_USD,
            max_band_bps: MAX_BAND_BPS,
            max_ema_gap_bps: MAX_EMA_GAP_BPS,
            refuse_risk: REFUSE_RISK,
        };
        let view = reader::check(feed, now, &policy).map_err(|r| {
            msg!("tailvault: refused, {:?}", r);
            error!(VaultError::from(r))
        })?;

        let price = view.cautious_low_e18();
        let quoted_cents = view
            .value_cents(collateral_amount, price)
            .ok_or_else(|| error!(VaultError::MathOverflow))?;
        let value_cents = view
            .exit_value_cents(collateral_amount, price)
            .ok_or_else(|| error!(VaultError::MathOverflow))?;
        let max_cents = value_cents * LTV_BPS / 10_000;
        msg!(
            "tailvault: collateral {} cents at the cautious price, {} cents if sold into the pool, limit {} cents, asked {}",
            quoted_cents,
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
            quoted_value_usd_cents: quoted_cents.min(u64::MAX as u128) as u64,
            exit_value_usd_cents: value_cents.min(u64::MAX as u128) as u64,
            price_age_secs: view.age_secs,
            band_bps: view.band_bps,
            ema_gap_bps: view.ema_gap_bps,
        });
        Ok(())
    }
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
    /// The collateral at the cautious price, before the sale's impact.
    pub quoted_value_usd_cents: u64,
    /// What selling it into the pool would return, the basis of the limit.
    pub exit_value_usd_cents: u64,
    pub price_age_secs: i64,
    pub band_bps: u32,
    pub ema_gap_bps: u64,
}
