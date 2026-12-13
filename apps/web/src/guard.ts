import type { FeedsResponse, Refusal, TokenRow } from "./api.js";
import { formatAge, formatBand, groupDigits } from "./format.js";

export type GuardKind = "usable" | "thin" | "stale" | "wide" | "cooling" | "never" | "bad";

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
  return { kind: "usable", label: "Usable" };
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
      return "The loan is more than 40% of the collateral's value at the low edge of the band.";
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
    case "bad_price":
      return "bad price";
  }
}

/** Parses the vault's log line for the collateral value and the limit. */
export function vaultFigures(logs: string[]): { valueCents: bigint; limitCents: bigint } | null {
  for (const l of logs) {
    const m = /collateral worth (\d+) cents at the low edge, limit (\d+) cents/.exec(l);
    if (m?.[1] && m[2]) return { valueCents: BigInt(m[1]), limitCents: BigInt(m[2]) };
  }
  return null;
}

export function tokenLabel(row: TokenRow): string {
  return row.symbol || `${row.mint.slice(0, 4)}…`;
}
