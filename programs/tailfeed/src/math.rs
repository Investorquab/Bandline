//! Integer price math shared by the program, the reader and the tests.

use crate::constants::BPS;

/// Smallest and largest exponent a quote may carry.
pub const MIN_EXPO: i32 = -30;
pub const MAX_EXPO: i32 = 0;

/// Price scaled to 18 decimals: `price * 10^(expo + 18)`.
/// `None` when the exponent is out of range or the value would overflow.
pub fn to_e18(price: u64, expo: i32) -> Option<u128> {
    if !(MIN_EXPO..=MAX_EXPO).contains(&expo) {
        return None;
    }
    let shift = expo + 18;
    if shift >= 0 {
        (price as u128).checked_mul(10u128.checked_pow(shift as u32)?)
    } else {
        Some(price as u128 / 10u128.pow((-shift) as u32))
    }
}

/// Size of the move from `old` to `new` in basis points of `old`.
/// Saturates at `u64::MAX`.
pub fn move_bps(old: u128, new: u128) -> u64 {
    if old == 0 {
        return u64::MAX;
    }
    let diff = old.abs_diff(new);
    match diff.checked_mul(BPS as u128) {
        Some(x) => u64::try_from(x / old).unwrap_or(u64::MAX),
        None => u64::MAX,
    }
}

/// Half-width of the confidence band in basis points.
///
/// `base_bps` plus the move that a trade of `ref_trade_usd` would cause in a
/// constant-product pool holding `reserve_usd_cents` in total (half on each
/// side): roughly `2 * trade / reserve`. Capped at 100%.
pub fn band_bps(reserve_usd_cents: u64, base_bps: u32, ref_trade_usd: u32) -> u32 {
    if reserve_usd_cents == 0 {
        return BPS as u32;
    }
    let impact = (ref_trade_usd as u128) * 2 * (BPS as u128) * 100 / (reserve_usd_cents as u128);
    let total = (base_bps as u128).saturating_add(impact);
    total.min(BPS as u128) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_prices() {
        assert_eq!(to_e18(4127, -5), Some(41_270_000_000_000_000));
        assert_eq!(to_e18(1, 0), Some(1_000_000_000_000_000_000));
        assert_eq!(to_e18(123, -30), Some(0));
        assert_eq!(to_e18(1, 1), None);
        assert_eq!(to_e18(1, -31), None);
        assert!(to_e18(u64::MAX, 0).is_some());
    }

    #[test]
    fn measures_moves() {
        assert_eq!(move_bps(100, 130), 3000);
        assert_eq!(move_bps(100, 70), 3000);
        assert_eq!(move_bps(100, 100), 0);
        assert_eq!(move_bps(0, 5), u64::MAX);
        assert_eq!(move_bps(1, u128::MAX), u64::MAX);
    }

    #[test]
    fn widens_band_on_thin_reserves() {
        // $1M reserve, $1,000 trade: 25 + 20 = 45 bps
        assert_eq!(band_bps(100_000_000, 25, 1_000), 45);
        // $10k reserve: 25 + 2000
        assert_eq!(band_bps(1_000_000, 25, 1_000), 2_025);
        // $100 reserve: capped
        assert_eq!(band_bps(10_000, 25, 1_000), 10_000);
        assert_eq!(band_bps(0, 25, 1_000), 10_000);
    }
}
