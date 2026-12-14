/** The server's JSON, as the page reads it. Big integers arrive as strings. */

export interface FeedView {
  price: string;
  expo: number;
  bandBps: number;
  reserveUsdCents: string;
  volume24hUsdCents: string;
  lastTradeTs: string;
  observedTs: string;
  postedTs: string;
  postedSlot: string;
  updates: string;
  decimals: number;
  /** Signed with the price: what CoinGecko reported about the token's authorities and sellability. */
  riskFlags: number;
  risk: { reported: string[]; unknown: string[] };
  /** The feed's 30-minute moving average, USD at 18 decimals. */
  emaE18: string;
}

export type Refusal =
  | { kind: "never_posted" }
  | { kind: "stale"; ageSecs: number }
  | { kind: "thin_liquidity"; reserveUsd: number }
  | { kind: "band_too_wide"; bandBps: number }
  | { kind: "token_risk"; flags: number }
  | { kind: "moving_fast"; gapBps: number }
  | { kind: "bad_price" };

export interface TokenRow {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
  feedAddress: string;
  feed: FeedView | null;
  vault: { ok: true } | { ok: false; refusal: Refusal };
  coingecko: { price: string; reserveUsd: string | null; volume24hUsd: string | null; readAt: number } | null;
  status: {
    lastCheckedAt: number | null;
    lastPostedAt: number | null;
    lastSignature: string | null;
    coolingUntil: number | null;
    coolingMoveBps: number | null;
    lastError: string | null;
  };
}

export interface Guards {
  maxQuoteAgeSecs: number;
  maxMoveBps: number;
  moveCooldownSecs: number;
  bandBaseBps: number;
  bandRefTradeUsd: number;
}

export interface VaultPolicy {
  maxAgeSecs: number;
  minReserveUsd: number;
  maxBandBps: number;
  maxEmaGapBps: number;
  refuseRisk: number;
}

export interface FeedsResponse {
  now: number;
  cluster: string;
  program: string;
  vaultProgram: string;
  publisher: string;
  guards: Guards | null;
  vaultPolicy: VaultPolicy;
  keeper: { intervalSecs: number; heartbeatSecs: number; moveBps: number; enabled: boolean } | null;
  tokens: TokenRow[];
}

export interface PostRecord {
  kind: "post" | "held";
  observedTs: number;
  at: number;
  price: string;
  expo: number;
  bandBps: number;
  reserveUsdCents: string;
  moveBps: number | null;
  source: "keeper" | "pull";
  signature: string | null;
}

export interface HistoryResponse {
  mint: string;
  now: number;
  records: PostRecord[];
}

export interface StatsResponse {
  startedAt: number;
  now: number;
  tracked: number;
  keeperPosts: number;
  pullPosts: number;
  feedsCreated: number;
  coinGeckoCalls: number;
  coinGeckoErrors: number;
  heldBack: Record<string, number>;
  refused: Record<string, number>;
  borrowChecks: { allowed: number; refused: number };
  borrowRefusals: Record<string, number>;
  landedSecs: { samples: number; median: number | null; p90: number | null };
}

export type PullOutcome =
  | { kind: "posted"; signature: string; moveBps: number | null; vaultLogs?: string[] }
  | { kind: "vault_refused"; reason: string; logs: string[] }
  | { kind: "skipped"; why: string }
  | { kind: "held_back"; why: "cooling"; moveBps: number; until: number }
  | { kind: "refused"; error: string; logs: string[] }
  | { kind: "no_price" };

export interface PullResponse {
  outcome: PullOutcome;
  feed: FeedView | null;
}

export type BorrowResponse =
  { allowed: true; logs: string[] } | { allowed: false; reason: string; logs: string[] };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSecs: number | null = null,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  } catch {
    throw new ApiError(0, "The Bandline server can't be reached right now.");
  }
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: string; retryAfterSecs?: number })
    | null;
  // A pull that was held back or refused answers 409 with a full body.
  if (res.ok || (res.status === 409 && body)) return body as T;
  throw new ApiError(
    res.status,
    body?.error ?? `The server answered ${res.status}.`,
    body?.retryAfterSecs ?? null,
  );
}

export const api = {
  feeds: () => call<FeedsResponse>("/api/feeds"),
  history: (mint: string) => call<HistoryResponse>(`/api/history?mint=${encodeURIComponent(mint)}`),
  stats: () => call<StatsResponse>("/api/stats"),
  pull: (mint: string) => call<PullResponse>("/api/pull", { method: "POST", body: JSON.stringify({ mint }) }),
  pullAndBorrow: (mint: string, collateralAmount: bigint, borrowUsdCents: bigint) =>
    call<PullResponse>("/api/pull-and-borrow", {
      method: "POST",
      body: JSON.stringify({
        mint,
        collateralAmount: collateralAmount.toString(),
        borrowUsdCents: borrowUsdCents.toString(),
      }),
    }),
  checkBorrow: (mint: string, collateralAmount: bigint, borrowUsdCents: bigint) =>
    call<BorrowResponse>("/api/check-borrow", {
      method: "POST",
      body: JSON.stringify({
        mint,
        collateralAmount: collateralAmount.toString(),
        borrowUsdCents: borrowUsdCents.toString(),
      }),
    }),
};

/** Explorer links for the cluster the server runs on. */
export function explorerTx(signature: string, cluster: string): string | null {
  if (cluster === "devnet") return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
  return null;
}

export function explorerAddress(address: string, cluster: string): string | null {
  if (cluster === "devnet") return `https://explorer.solana.com/address/${address}?cluster=devnet`;
  return null;
}
