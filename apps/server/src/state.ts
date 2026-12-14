/** What the server remembers between keeper runs, for the page and /api/stats. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
  /** When the keeper first started with this data folder; kept across restarts. */
  startedAt = Math.floor(Date.now() / 1000);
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

  /** Keeps the counts in the data folder, so a restart or a release doesn't reset them. */
  saveTo(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const f = join(dataDir, "stats.json");
    writeFileSync(`${f}.tmp`, JSON.stringify(this));
    renameSync(`${f}.tmp`, f);
  }

  /** Loads saved counts; a missing or unreadable file leaves them at zero. */
  restoreFrom(dataDir: string) {
    const f = join(dataDir, "stats.json");
    if (!existsSync(f)) return;
    try {
      const s = JSON.parse(readFileSync(f, "utf8")) as Partial<Stats>;
      const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
      const map = (v: unknown) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "number" && x >= 0))
          : {};
      this.startedAt = n(s.startedAt, this.startedAt);
      this.keeperPosts = n(s.keeperPosts, 0);
      this.pullPosts = n(s.pullPosts, 0);
      this.feedsCreated = n(s.feedsCreated, 0);
      this.coinGeckoCalls = n(s.coinGeckoCalls, 0);
      this.coinGeckoErrors = n(s.coinGeckoErrors, 0);
      this.heldBack = map(s.heldBack);
      this.refused = map(s.refused);
      this.borrowChecks = {
        allowed: n(s.borrowChecks?.allowed, 0),
        refused: n(s.borrowChecks?.refused, 0),
      };
      this.borrowRefusals = map(s.borrowRefusals);
    } catch {
      // Start from zero rather than refuse to start.
    }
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
