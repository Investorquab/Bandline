import type { FeedsResponse, Refusal, TokenRow } from "./api.js";
import { formatAge, formatBand, groupDigits } from "./format.js";

export type GuardKind = "usable" | "thin" | "stale" | "wide" | "risky" | "fast" | "cooling" | "never" | "bad";

export interface GuardState {
  kind: GuardKind;
  label: string;
}

/**
 * What the demo vault would say about this feed right now, in words. A held
 * back move is shown first, because it explains why the feed is aging.
 */
export function guardState(row: TokenRow, now: number, policy: FeedsResponse["vaultPolicy"]): GuardState {
  const st = row.status;
  if (st.coolingUntil && st.coolingUntil > now && st.coolingMoveBps !== null) {
    const pct = Math.round(st.coolingMoveBps / 100);
    const mins = Math.max(1, Math.ceil((st.coolingUntil - now) / 60));
    return { kind: "cooling", label: `Moved ${pct}%, cooling ${mins} min` };
  }
  const f = row.feed;
  if (!f || f.updates === "0") return { kind: "never", label: "Not posted yet" };
  const age = now - Number(f.observedTs);
  if (age > policy.maxAgeSecs) return { kind: "stale", label: `Stale: over ${policy.maxAgeSecs} s` };
  const reserveUsd = Number(BigInt(f.reserveUsdCents) / 100n);
  if (reserveUsd < policy.minReserveUsd) {
    return { kind: "thin", label: `Thin: under $${shortUsd(policy.minReserveUsd)} floor` };
  }
  if (f.bandBps > policy.maxBandBps) {
    return { kind: "wide", label: `Band over ${formatBand(policy.maxBandBps).slice(1)}` };
  }
  if ((f.riskFlags & policy.refuseRisk) !== 0) {
    return { kind: "risky", label: `Risk: ${f.risk.reported.join(", ")}` };
  }
  const gap = emaGapBps(f);
  if (gap !== null && gap > policy.maxEmaGapBps) {
    return { kind: "fast", label: `${Math.round(gap / 100)}% off its average` };
  }
  return { kind: "usable", label: "Usable" };
}

/** Gap between the price and its 30-minute average, in basis points, as the reader measures it. */
export function emaGapBps(f: TokenRow["feed"]): number | null {
  if (!f || f.updates === "0") return null;
  const mid = toE18(BigInt(f.price), f.expo);
  if (mid === null) return null;
  const ema = BigInt(f.emaE18 || "0") === 0n ? mid : BigInt(f.emaE18);
  if (ema === 0n) return null;
  const diff = mid > ema ? mid - ema : ema - mid;
  return Number((diff * 10_000n) / ema);
}

function toE18(price: bigint, expo: number): bigint | null {
  if (expo < -30 || expo > 0) return null;
  const shift = expo + 18;
  return shift >= 0 ? price * 10n ** BigInt(shift) : price / 10n ** BigInt(-shift);
}

/**
 * What selling tokens worth `valueCents` returns from a pool holding
 * `reserveUsdCents` in total, half on each side: the vault's exit value.
 */
export function exitValueCents(valueCents: bigint, reserveUsdCents: bigint): bigint {
  const depth = reserveUsdCents / 2n;
  if (depth === 0n || valueCents === 0n) return 0n;
  return (valueCents * depth) / (depth + valueCents);
}

function shortUsd(n: number): string {
  return n >= 1000 && n % 1000 === 0 ? `${n / 1000}K` : groupDigits(String(n));
}

/** Why the vault refused, in a sentence, from the program's error name. */
export function refusalSentence(
  reason: string,
  row: TokenRow | undefined,
  now: number,
  policy: FeedsResponse["vaultPolicy"],
): string {
  const f = row?.feed;
  switch (reason) {
    case "FeedNeverPosted":
      return "Nothing has been posted for this token yet, so the vault has no price to lend against.";
    case "FeedStale": {
      const age = f ? formatAge(now - Number(f.observedTs)) : "too long";
      return `The last price was read from CoinGecko ${age} ago. The vault only lends against prices under ${policy.maxAgeSecs} s old.`;
    }
    case "ThinLiquidity": {
      const r = f ? `$${groupDigits((BigInt(f.reserveUsdCents) / 100n).toString())}` : "too little";
      return `This token has ${r} in pool reserves. The vault only lends against feeds above $${groupDigits(String(policy.minReserveUsd))}.`;
    }
    case "BandTooWide":
      return `The price band is ${f ? formatBand(f.bandBps) : "too wide"}, wider than the vault's ${formatBand(policy.maxBandBps)} limit.`;
    case "BorrowTooLarge":
      return "The loan is more than 40% of what the collateral would sell for in the token's pool, at the cautious price.";
    case "PriceMovingFast": {
      const gap = emaGapBps(f ?? null);
      return `The price is ${gap === null ? "too far" : `${(gap / 100).toFixed(1)}%`} away from its 30-minute average, more than the vault's ${policy.maxEmaGapBps / 100}%. A thin pool is easiest to push in a fast move, so the vault waits for the average to catch up.`;
    }
    case "TokenRisk": {
      const what = f?.risk.reported.join(" and ") || "a risk the vault refuses";
      return `CoinGecko reports ${what} for this token, signed with its price. Whoever holds that authority could mint new supply or freeze holders, so the vault won't lend against it.`;
    }
    case "BadPrice":
      return "The feed's price can't be used.";
    case "MathOverflow":
      return "The amounts are too large for the vault to value.";
    default:
      return "The vault refused the loan.";
  }
}

/** The same refusal as the reader returns it in /api/feeds. */
export function refusalShort(r: Refusal): string {
  switch (r.kind) {
    case "never_posted":
      return "not posted yet";
    case "stale":
      return `stale, ${formatAge(r.ageSecs)}`;
    case "thin_liquidity":
      return `thin, $${groupDigits(String(r.reserveUsd))}`;
    case "band_too_wide":
      return `band ${formatBand(r.bandBps)}`;
    case "token_risk":
      return "token risk";
    case "moving_fast":
      return `${Math.round(r.gapBps / 100)}% off its average`;
    case "bad_price":
      return "bad price";
  }
}

/** Parses the vault's log line: value at the cautious price, what it sells for, and the limit. */
export function vaultFigures(
  logs: string[],
): { quotedCents: bigint; exitCents: bigint; limitCents: bigint } | null {
  for (const l of logs) {
    const m =
      /collateral (\d+) cents at the cautious price, (\d+) cents if sold into the pool, limit (\d+) cents/.exec(
        l,
      );
    if (m?.[1] && m[2] && m[3]) {
      return { quotedCents: BigInt(m[1]), exitCents: BigInt(m[2]), limitCents: BigInt(m[3]) };
    }
  }
  return null;
}

export function tokenLabel(row: TokenRow): string {
  return row.symbol || `${row.mint.slice(0, 4)}…`;
}
