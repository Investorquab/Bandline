use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Can change the publisher and the guard settings.
    pub admin: Pubkey,
    /// The Ed25519 key whose signed quotes the program accepts.
    pub publisher: Pubkey,
    /// A quote must reach the chain within this many seconds of its read time.
    pub max_quote_age_secs: u32,
    /// Largest move, in basis points, accepted while inside the cooldown.
    pub max_move_bps: u32,
    /// After this many seconds since the last post, any move is accepted.
    pub move_cooldown_secs: u32,
    /// Floor of the confidence band, in basis points.
    pub band_base_bps: u32,
    /// The band adds the move a trade of this size (USD) would cause in a
    /// constant-product pool holding the feed's reserve.
    pub band_ref_trade_usd: u32,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Feed {
    pub mint: Pubkey,
    /// Price in USD = price * 10^expo.
    pub price: u64,
    pub expo: i32,
    /// Half-width of the confidence band, in basis points of the price.
    pub band_bps: u32,
    pub reserve_usd_cents: u64,
    pub volume_24h_usd_cents: u64,
    /// Last trade time reported by CoinGecko (0 if none).
    pub last_trade_ts: i64,
    /// When the signer read CoinGecko.
    pub observed_ts: i64,
    /// Cluster clock when the post landed.
    pub posted_ts: i64,
    pub posted_slot: u64,
    pub updates: u64,
    /// Token decimals, signed with each quote. Fixed after the first post.
    pub decimals: u8,
    /// Token risk flags from the latest quote (see `risk`).
    pub risk_flags: u8,
    /// Time-weighted moving average of the price, 18 decimals (USD),
    /// updated on every post with a 30-minute time constant.
    pub ema_e18: u128,
    pub bump: u8,
}
