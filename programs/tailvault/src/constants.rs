/// The demo lending policy. A real lender would pick its own numbers.
pub const MAX_PRICE_AGE_SECS: i64 = 120;
pub const MIN_RESERVE_USD: u64 = 25_000;
pub const MAX_BAND_BPS: u32 = 1_500;
/// Loan to value, applied to the low edge of the price band.
pub const LTV_BPS: u128 = 4_000;
