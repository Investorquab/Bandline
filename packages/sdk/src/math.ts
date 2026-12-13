import { BPS } from "./constants.js";

/** Mirrors `math.rs`. */
export const MIN_EXPO = -30;
export const MAX_EXPO = 0;

export function toE18(price: bigint, expo: number): bigint | null {
  if (expo < MIN_EXPO || expo > MAX_EXPO) return null;
  const shift = expo + 18;
  return shift >= 0 ? price * 10n ** BigInt(shift) : price / 10n ** BigInt(-shift);
}

const U64_MAX = (1n << 64n) - 1n;

export function moveBps(oldPx: bigint, newPx: bigint): bigint {
  if (oldPx === 0n) return U64_MAX;
  const diff = newPx > oldPx ? newPx - oldPx : oldPx - newPx;
  const bps = (diff * BigInt(BPS)) / oldPx;
  return bps > U64_MAX ? U64_MAX : bps;
}

export function bandBps(reserveUsdCents: bigint, baseBps: number, refTradeUsd: number): number {
  if (reserveUsdCents === 0n) return BPS;
  const impact = (BigInt(refTradeUsd) * 2n * BigInt(BPS) * 100n) / reserveUsdCents;
  const total = BigInt(baseBps) + impact;
  return Number(total > BigInt(BPS) ? BigInt(BPS) : total);
}

/** Mirrors `ema_step` in `math.rs`: one step of the feed's moving average. */
export function emaStep(prevE18: bigint, newE18: bigint, dtSecs: number, tauSecs: number): bigint {
  if (prevE18 === 0n || tauSecs <= 0 || dtSecs >= tauSecs * 10) return newE18;
  const dt = BigInt(Math.max(0, dtSecs));
  const ppm = 1_000_000n;
  const w = (dt * ppm) / (dt + BigInt(tauSecs));
  const diff = newE18 > prevE18 ? newE18 - prevE18 : prevE18 - newE18;
  const step = (diff * w) / ppm;
  return newE18 >= prevE18 ? prevE18 + step : prevE18 - step;
}

/**
 * Mirrors `exit_value_cents` in `math.rs`: what selling tokens worth
 * `valueCents` returns from a constant-product pool holding
 * `reserveUsdCents` in total, half on each side, before fees.
 */
export function exitValueCents(valueCents: bigint, reserveUsdCents: bigint): bigint {
  const depth = reserveUsdCents / 2n;
  if (depth === 0n || valueCents === 0n) return 0n;
  return (valueCents * depth) / (depth + valueCents);
}
