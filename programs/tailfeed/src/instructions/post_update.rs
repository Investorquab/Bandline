use anchor_lang::prelude::*;

use crate::{
    constants::{
        CONFIG_SEED, EMA_MAX_STEP_SECS, EMA_TIME_CONSTANT_SECS, FEED_SEED, MAX_CLOCK_SKEW_SECS,
        MAX_DECIMALS,
    },
    error::TailfeedError,
    math::{band_bps, ema_step, move_bps, to_e18},
    message::Quote,
    risk,
    sigcheck::previous_ed25519,
    state::{Config, Feed},
};

/// Posts a signed quote. Anyone may send it; the quote's signature is what
/// counts. The transaction must hold an Ed25519 signature check right before
/// this instruction.
#[derive(Accounts)]
pub struct PostUpdate<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [FEED_SEED, feed.mint.as_ref()], bump = feed.bump)]
    pub feed: Account<'info, Feed>,
    /// CHECK: the address is checked against the instructions sysvar id.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
}

pub fn handle_post_update(ctx: Context<PostUpdate>) -> Result<()> {
    let config = &ctx.accounts.config;
    let signed = previous_ed25519(&ctx.accounts.instructions.to_account_info())?;
    require_keys_eq!(
        signed.signer,
        config.publisher,
        TailfeedError::UnknownPublisher
    );

    let q = Quote::parse(&signed.message).ok_or_else(|| error!(TailfeedError::BadQuote))?;
    let feed = &mut ctx.accounts.feed;
    require_keys_eq!(q.program_id, crate::ID, TailfeedError::BadQuote);
    require_keys_eq!(q.mint, feed.mint, TailfeedError::BadQuote);
    require!(q.decimals <= MAX_DECIMALS, TailfeedError::BadQuote);
    require!(risk::valid(q.risk_flags), TailfeedError::BadQuote);
    // A mint's decimals never change, so a quote that says otherwise is wrong.
    require!(
        feed.updates == 0 || q.decimals == feed.decimals,
        TailfeedError::DecimalsChanged
    );

    let clock = Clock::get()?;
    let now = clock.unix_timestamp;
    require!(
        q.observed_ts <= now + MAX_CLOCK_SKEW_SECS,
        TailfeedError::QuoteFromFuture
    );
    require!(
        now - q.observed_ts <= config.max_quote_age_secs as i64,
        TailfeedError::QuoteTooOld
    );
    require!(
        q.observed_ts > feed.observed_ts,
        TailfeedError::QuoteNotNewer
    );

    let new_px = match to_e18(q.price, q.expo) {
        // Zero at 18 decimals would read as no price and as an endless move.
        Some(p) if p > 0 => p,
        _ => return err!(TailfeedError::BadPrice),
    };

    if feed.updates > 0 && now - feed.posted_ts < config.move_cooldown_secs as i64 {
        let old_px = to_e18(feed.price, feed.expo).unwrap_or(0);
        let moved = move_bps(old_px, new_px);
        if moved > config.max_move_bps as u64 {
            msg!(
                "tailfeed: move of {} bps refused, limit {}",
                moved,
                config.max_move_bps
            );
            return err!(TailfeedError::PriceJumped);
        }
    }

    // The average weighs the new price by the time since the last post, so
    // a burst of posts after someone pushes a thin pool barely moves it. A
    // post after a quiet spell counts as EMA_MAX_STEP_SECS at most: the jump
    // guard above has lapsed by then, and the average must not lapse with it.
    let since_last = if feed.updates == 0 {
        0
    } else {
        (now - feed.posted_ts).min(EMA_MAX_STEP_SECS)
    };
    feed.ema_e18 = ema_step(feed.ema_e18, new_px, since_last, EMA_TIME_CONSTANT_SECS);

    feed.price = q.price;
    feed.expo = q.expo;
    feed.band_bps = band_bps(
        q.reserve_usd_cents,
        config.band_base_bps,
        config.band_ref_trade_usd,
    );
    feed.reserve_usd_cents = q.reserve_usd_cents;
    feed.volume_24h_usd_cents = q.volume_24h_usd_cents;
    feed.last_trade_ts = q.last_trade_ts;
    feed.observed_ts = q.observed_ts;
    feed.decimals = q.decimals;
    feed.risk_flags = q.risk_flags;
    feed.posted_ts = now;
    feed.posted_slot = clock.slot;
    feed.updates = feed.updates.saturating_add(1);

    emit!(FeedUpdated {
        mint: feed.mint,
        price: feed.price,
        expo: feed.expo,
        band_bps: feed.band_bps,
        reserve_usd_cents: feed.reserve_usd_cents,
        ema_e18: feed.ema_e18,
        risk_flags: feed.risk_flags,
        observed_ts: feed.observed_ts,
        slot: feed.posted_slot,
    });
    Ok(())
}

#[event]
pub struct FeedUpdated {
    pub mint: Pubkey,
    pub price: u64,
    pub expo: i32,
    pub band_bps: u32,
    pub reserve_usd_cents: u64,
    pub ema_e18: u128,
    pub risk_flags: u8,
    pub observed_ts: i64,
    pub slot: u64,
}
