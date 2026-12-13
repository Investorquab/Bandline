/** What the server remembers between keeper runs, for the page and /api/stats. */

export interface MintStatus {
  lastCheckedAt: number | null;
  lastPostedAt: number | null;
  lastSignature: string | null;
  /** Set when a big move was held back; the feed is left to age until then. */
  coolingUntil: number | null;
  coolingMoveBps: number | null;
  lastError: string | null;
}

export class Stats {
  readonly startedAt = Math.floor(Date.now() / 1000);
  keeperPosts = 0;
  pullPosts = 0;
  feedsCreated = 0;
  coinGeckoCalls = 0;
  coinGeckoErrors = 0;
  heldBack: Record<string, number> = {};
  refused: Record<string, number> = {};
  borrowChecks = { allowed: 0, refused: 0 };
  borrowRefusals: Record<string, number> = {};

  bump(map: Record<string, number>, key: string) {
    map[key] = (map[key] ?? 0) + 1;
  }
}

export function emptyStatus(): MintStatus {
  return {
    lastCheckedAt: null,
    lastPostedAt: null,
    lastSignature: null,
    coolingUntil: null,
    coolingMoveBps: null,
    lastError: null,
  };
}
