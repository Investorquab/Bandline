import { ApiError, api, type FeedsResponse, type TokenRow } from "./api.js";

type Listener = () => void;

/**
 * The live feed list, refreshed every few seconds while the tab is visible.
 * Ages are counted against the server's clock, not the visitor's.
 */
export class FeedStore {
  data: FeedsResponse | null = null;
  error: string | null = null;
  private offsetSecs = 0;
  private readonly listeners = new Set<Listener>();
  private timer: number | null = null;
  private inflight: Promise<void> | null = null;

  constructor(private readonly everyMs = 10_000) {}

  start() {
    void this.refresh();
    this.timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void this.refresh();
    }, this.everyMs);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void this.refresh();
    });
  }

  stop() {
    if (this.timer !== null) window.clearInterval(this.timer);
  }

  refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.inflight = api
      .feeds()
      .then((d) => {
        this.data = d;
        this.error = null;
        this.offsetSecs = d.now - Date.now() / 1000;
      })
      .catch((e: unknown) => {
        this.error = e instanceof ApiError ? e.message : "The feed list couldn't be loaded.";
      })
      .finally(() => {
        this.inflight = null;
        this.emit();
      });
    return this.inflight;
  }

  nowSecs(): number {
    return Math.floor(Date.now() / 1000 + this.offsetSecs);
  }

  token(mint: string): TokenRow | undefined {
    return this.data?.tokens.find((t) => t.mint === mint);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }
}

/**
 * The token to feature: the usable feed with the most pool reserve, or any
 * posted feed if none is usable yet.
 */
export function featuredMint(data: FeedsResponse | null): string | null {
  if (!data || data.tokens.length === 0) return null;
  const posted = data.tokens.filter((t) => t.feed && t.feed.updates !== "0");
  const usable = posted.filter((t) => t.vault.ok);
  const pool = usable.length > 0 ? usable : posted.length > 0 ? posted : data.tokens;
  let best = pool[0];
  for (const t of pool) {
    if (best && BigInt(t.feed?.reserveUsdCents ?? "0") > BigInt(best.feed?.reserveUsdCents ?? "0")) best = t;
  }
  return best?.mint ?? null;
}

/** A thin token for the borrow demo, so the refusal is easy to see. */
export function thinMint(data: FeedsResponse | null): string | null {
  if (!data) return null;
  const min = BigInt(data.vaultPolicy.minReserveUsd) * 100n;
  const thin = data.tokens.find(
    (t) => t.feed && t.feed.updates !== "0" && BigInt(t.feed.reserveUsdCents) < min,
  );
  return thin?.mint ?? null;
}
