use tailfeed::risk;

/// The demo lending policy. A real lender would pick its own numbers.
pub const MAX_PRICE_AGE_SECS: i64 = 120;
pub const MIN_RESERVE_USD: u64 = 25_000;
pub const MAX_BAND_BPS: u32 = 1_500;
/// Refuse while the price sits more than 20% from its 30-minute average.
pub const MAX_EMA_GAP_BPS: u32 = 2_000;
/// Refuse tokens whose issuer can still mint or freeze, and honeypots.
pub const REFUSE_RISK: u8 = risk::MINT_AUTHORITY | risk::FREEZE_AUTHORITY | risk::HONEYPOT;
/// Loan to value, applied to what the collateral would fetch if sold.
pub const LTV_BPS: u128 = 4_000;
