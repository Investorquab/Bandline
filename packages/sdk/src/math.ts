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
