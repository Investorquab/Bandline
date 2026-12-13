import type { Feed } from "./accounts.js";
import { exitValueCents, moveBps, toE18 } from "./math.js";
import { RISK } from "./risk.js";

/** Mirrors `reader.rs`, so a page can show what a program would decide. */
export interface Policy {
  maxAgeSecs: number;
  minReserveUsd: number;
  maxBandBps: number;
  /** Largest gap between the price and its 30-minute average, in basis points. */
  maxEmaGapBps: number;
  /** Reported risk flags that make the token unusable for this reader. */
  refuseRisk: number;
}

export type Refusal =
  | { kind: "never_posted" }
  | { kind: "stale"; ageSecs: number }
  | { kind: "thin_liquidity"; reserveUsd: number }
  | { kind: "band_too_wide"; bandBps: number }
  | { kind: "token_risk"; flags: number }
  | { kind: "moving_fast"; gapBps: number }
  | { kind: "bad_price" };

export interface PriceView {
  lowE18: bigint;
  midE18: bigint;
  highE18: bigint;
  emaLowE18: bigint;
  emaE18: bigint;
  emaHighE18: bigint;
  /** Gap between the price and its average, in basis points of the average. */
  emaGapBps: number;
  bandBps: number;
  reserveUsd: number;
  reserveUsdCents: bigint;
  ageSecs: number;
  decimals: number;
  riskFlags: number;
}

export type CheckResult = { ok: true; view: PriceView } | { ok: false; refusal: Refusal };

function band(mid: bigint, bandBps: number): [bigint, bigint] {
  const half = (mid * BigInt(bandBps)) / 10_000n;
  return [mid - half, mid + half];
}

export function check(feed: Feed, nowSecs: number, policy: Policy): CheckResult {
  if (feed.updates === 0n) return { ok: false, refusal: { kind: "never_posted" } };
  const ageSecs = Math.max(0, nowSecs - Number(feed.observedTs));
  if (ageSecs > policy.maxAgeSecs) return { ok: false, refusal: { kind: "stale", ageSecs } };
  const reserveUsd = Number(feed.reserveUsdCents / 100n);
  if (reserveUsd < policy.minReserveUsd)
    return { ok: false, refusal: { kind: "thin_liquidity", reserveUsd } };
  if (feed.bandBps > policy.maxBandBps) {
    return { ok: false, refusal: { kind: "band_too_wide", bandBps: feed.bandBps } };
  }
  const flags = feed.riskFlags & policy.refuseRisk;
  if (flags !== 0) return { ok: false, refusal: { kind: "token_risk", flags } };
  const mid = toE18(feed.price, feed.expo);
  if (mid === null) return { ok: false, refusal: { kind: "bad_price" } };
  const ema = feed.emaE18 === 0n ? mid : feed.emaE18;
  const gap = moveBps(ema, mid);
  const gapBps = gap > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(gap);
  if (gapBps > policy.maxEmaGapBps) return { ok: false, refusal: { kind: "moving_fast", gapBps } };
  const [lowE18, highE18] = band(mid, feed.bandBps);
  const [emaLowE18, emaHighE18] = band(ema, feed.bandBps);
  return {
    ok: true,
    view: {
      lowE18,
      midE18: mid,
      highE18,
      emaLowE18,
      emaE18: ema,
      emaHighE18,
      emaGapBps: gapBps,
      bandBps: feed.bandBps,
      reserveUsd,
      reserveUsdCents: feed.reserveUsdCents,
      ageSecs,
      decimals: feed.decimals,
      riskFlags: feed.riskFlags,
    },
  };
}

/** The lower of the band's low edge and the average's: the price collateral is valued at. */
export function cautiousLowE18(v: PriceView): bigint {
  // Math.min doesn't take bigints.
  if (v.emaLowE18 < v.lowE18) return v.emaLowE18;
  return v.lowE18;
}

/** The higher of the two high edges: the price debt is valued at. */
export function cautiousHighE18(v: PriceView): bigint {
  if (v.emaHighE18 > v.highE18) return v.emaHighE18;
  return v.highE18;
}

/** The demo vault's policy, matching `tailvault/src/constants.rs`. */
export const VAULT_POLICY: Policy = {
  maxAgeSecs: 120,
  minReserveUsd: 25_000,
  maxBandBps: 1_500,
  maxEmaGapBps: 2_000,
  refuseRisk: RISK.MINT_AUTHORITY | RISK.FREEZE_AUTHORITY | RISK.HONEYPOT,
};
export const VAULT_LTV_BPS = 4_000n;

/** Collateral value in USD cents at `priceE18`, as `tailvault` computes it. */
export function collateralValueCents(amount: bigint, decimals: number, priceE18: bigint): bigint {
  return (amount * priceE18) / 10n ** BigInt(decimals) / 10n ** 16n;
}

/**
 * What `tailvault` would lend against `amount` base units: the value at the
 * cautious price, what selling all of it into the pool would return, and 40%
 * of that.
 */
export function vaultLimit(view: PriceView, amount: bigint) {
  const price = cautiousLowE18(view);
  const quotedCents = collateralValueCents(amount, view.decimals, price);
  const exitCents = exitValueCents(quotedCents, view.reserveUsdCents);
  return { priceE18: price, quotedCents, exitCents, maxBorrowCents: (exitCents * VAULT_LTV_BPS) / 10_000n };
}

/** Formats an 18-decimal USD price with enough digits for long-tail tokens. */
export function formatE18(e18: bigint, sig = 4): string {
  if (e18 === 0n) return "0";
  const s = e18.toString().padStart(19, "0");
  const int = s.slice(0, -18).replace(/^0+(?=\d)/, "");
  const frac = s.slice(-18);
  if (int !== "0") {
    const keep = Math.max(2, sig - int.length);
    return `${int}.${frac.slice(0, keep)}`;
  }
  const lead = frac.search(/[1-9]/);
  return `0.${frac.slice(0, lead + sig)}`;
}
