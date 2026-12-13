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

/// Parts per million, the precision of the moving average's weight.
const PPM: u128 = 1_000_000;

/// One step of the feed's moving average, at 18 decimals.
///
/// The new price gets weight `dt / (dt + tau)`, so a price that holds for a
/// time constant moves the average halfway there and a burst of quick posts
/// barely moves it. With no previous average the average starts at the new
/// price. It never restarts after a gap: a long gap only moves it closer.
pub fn ema_step(prev_e18: u128, new_e18: u128, dt_secs: i64, tau_secs: i64) -> u128 {
    if prev_e18 == 0 || tau_secs <= 0 {
        return new_e18;
    }
    let dt = dt_secs.max(0) as u128;
    let w = dt * PPM / (dt + tau_secs as u128);
    let diff = prev_e18.abs_diff(new_e18);
    // floor(diff * w / PPM) without overflow: split diff into q * PPM + r.
    let step = diff / PPM * w + diff % PPM * w / PPM;
    if new_e18 >= prev_e18 {
        prev_e18 + step
    } else {
        prev_e18 - step
    }
}

/// What selling tokens worth `value_cents` at the quoted price would return,
/// in USD cents, from a constant-product pool holding `reserve_usd_cents` in
/// total (half on each side), before fees: `v * d / (d + v)` with `d` the
/// pool's USD on the other side. Never more than `d`, however large the sale.
pub fn exit_value_cents(value_cents: u128, reserve_usd_cents: u64) -> u128 {
    let depth = (reserve_usd_cents / 2) as u128;
    if depth == 0 || value_cents == 0 {
        return 0;
    }
    // v * d / (d + v) = d - d^2 / (d + v), rounded down. d is under 2^63,
    // so d^2 fits in a u128 and nothing overflows however large v is.
    let sum = depth.saturating_add(value_cents);
    depth - (depth * depth).div_ceil(sum)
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

    #[test]
    fn averages_by_time() {
        let one = 1_000_000_000_000_000_000u128;
        // First post: the average is the price.
        assert_eq!(ema_step(0, one, 0, 1_800), one);
        // Same time as the last post: no weight.
        assert_eq!(ema_step(one, 2 * one, 0, 1_800), one);
        // One time constant later: halfway.
        assert_eq!(ema_step(one, 2 * one, 1_800, 1_800), one + one / 2);
        // Ninety seconds after: under 5% of the way.
        assert_eq!(
            ema_step(one, 2 * one, 90, 1_800),
            one + one * 47_619 / 1_000_000
        );
        // Downward moves too.
        assert_eq!(ema_step(2 * one, one, 1_800, 1_800), one + one / 2);
        // Ten time constants: 10/11 of the way, never a restart.
        assert_eq!(
            ema_step(one, 3 * one, 18_000, 1_800),
            one + 2 * one * 909_090 / 1_000_000
        );
        // Huge prices don't overflow.
        let big = u128::MAX / 4;
        assert!(ema_step(big, big / 2, 900, 1_800) < big);
    }

    #[test]
    fn many_quick_posts_never_outrun_the_average() {
        // 360 posts five seconds apart cover one time constant. However the
        // time is split, the average gets no closer than 1 - 1/e of the way
        // (0.632); rounding down only keeps it further back.
        let one = 1_000_000_000_000_000_000u128;
        let mut ema = one;
        for _ in 0..360 {
            ema = ema_step(ema, 2 * one, 5, 1_800);
        }
        assert!(ema > one + one * 62 / 100);
        assert!(ema < one + one * 633 / 1_000);
    }

    #[test]
    fn values_an_exit() {
        // $1,000 into a $1M pool ($500K a side): about $998.
        assert_eq!(exit_value_cents(100_000, 100_000_000), 99_800);
        // Selling as much as the pool's other side returns half of it.
        assert_eq!(exit_value_cents(50_000_000, 100_000_000), 25_000_000);
        // A sale far beyond the pool returns just under the whole other side.
        assert_eq!(exit_value_cents(u128::MAX, 100_000_000), 49_999_999);
        assert_eq!(exit_value_cents(100_000, 0), 0);
    }
}
