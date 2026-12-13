import type { Feed } from "./accounts.js";
import { toE18 } from "./math.js";

/** Mirrors `reader.rs`, so a page can show what a program would decide. */
export interface Policy {
  maxAgeSecs: number;
  minReserveUsd: number;
  maxBandBps: number;
}

export type Refusal =
  | { kind: "never_posted" }
  | { kind: "stale"; ageSecs: number }
  | { kind: "thin_liquidity"; reserveUsd: number }
  | { kind: "band_too_wide"; bandBps: number }
  | { kind: "bad_price" };

export interface PriceView {
  lowE18: bigint;
  midE18: bigint;
  highE18: bigint;
  bandBps: number;
  reserveUsd: number;
  ageSecs: number;
  decimals: number;
}

export type CheckResult = { ok: true; view: PriceView } | { ok: false; refusal: Refusal };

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
  const mid = toE18(feed.price, feed.expo);
  if (mid === null) return { ok: false, refusal: { kind: "bad_price" } };
  const half = (mid * BigInt(feed.bandBps)) / 10_000n;
  return {
    ok: true,
    view: {
      lowE18: mid - half,
      midE18: mid,
      highE18: mid + half,
      bandBps: feed.bandBps,
      reserveUsd,
      ageSecs,
      decimals: feed.decimals,
    },
  };
}

/** The demo vault's policy, matching `tailvault/src/constants.rs`. */
export const VAULT_POLICY: Policy = { maxAgeSecs: 120, minReserveUsd: 25_000, maxBandBps: 1_500 };
export const VAULT_LTV_BPS = 4_000n;

/** Collateral value in USD cents at `priceE18`, as `tailvault` computes it. */
export function collateralValueCents(amount: bigint, decimals: number, priceE18: bigint): bigint {
  return (amount * priceE18) / 10n ** BigInt(decimals) / 10n ** 16n;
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
