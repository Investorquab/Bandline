import { PublicKey } from "@solana/web3.js";
import { bandBps, type Feed, type Config as FeedConfig, moveBps, toE18 } from "@tailfeed/sdk";
import type { Chain } from "./chain.js";
import { PostError } from "./chain.js";
import type { CoinGeckoClient, TokenSnapshot } from "./coingecko.js";
import { History, type PostRecord } from "./history.js";
import { quoteFrom } from "./quoter.js";
import { KeyedLock } from "./ratelimit.js";
import { emptyStatus, type MintStatus, Stats } from "./state.js";
import type { TrackedToken } from "./tokens.js";

export type PostOutcome =
  | { kind: "posted"; signature: string; moveBps: number | null }
  | { kind: "skipped"; why: string }
  | { kind: "held_back"; why: "cooling"; moveBps: number; until: number }
  | { kind: "refused"; error: string; logs: string[] }
  | { kind: "no_price" };

export interface Clock {
  nowSecs(): number;
}

export const systemClock: Clock = { nowSecs: () => Math.floor(Date.now() / 1000) };

/**
 * Everything that turns CoinGecko numbers into posts: used by the keeper
 * loop and by visitors' pulls, so both follow the same rules.
 */
export class Feeder {
  readonly status = new Map<string, MintStatus>();
  readonly latest = new Map<string, TokenSnapshot & { readAt: number }>();
  readonly stats = new Stats();
  private readonly lock = new KeyedLock();
  feedConfig: FeedConfig | null = null;

  constructor(
    readonly chain: Chain,
    readonly cg: CoinGeckoClient,
    readonly publisher: import("@solana/web3.js").Keypair,
    public tokens: TrackedToken[],
    readonly clock: Clock = systemClock,
    readonly history: History = new History(),
  ) {}

  tracked(mint: string): TrackedToken | undefined {
    return this.tokens.find((t) => t.mint === mint);
  }

  statusOf(mint: string): MintStatus {
    let s = this.status.get(mint);
    if (!s) {
      s = emptyStatus();
      this.status.set(mint, s);
    }
    return s;
  }

  async refreshConfig(): Promise<FeedConfig> {
    const c = await this.chain.readConfig();
    if (!c) throw new Error("Tailfeed is not initialized on this cluster (run the init script)");
    if (!c.publisher.equals(this.publisher.publicKey)) {
      throw new Error("The on-chain publisher is a different key from PUBLISHER_KEYPAIR");
    }
    this.feedConfig = c;
    return c;
  }

  async readPrices(mints: string[]): Promise<Map<string, TokenSnapshot>> {
    this.stats.coinGeckoCalls += Math.ceil(mints.length / 100);
    try {
      const prices = await this.cg.tokenPrices(mints);
      const readAt = this.clock.nowSecs();
      for (const [m, snap] of prices) this.latest.set(m, { ...snap, readAt });
      return prices;
    } catch (e) {
      this.stats.coinGeckoErrors += 1;
      throw e;
    }
  }

  /**
   * Posts `snap` for `mint` if it should be posted. `force` skips the
   * heartbeat and small-move test (a visitor's pull) but never the guards.
   */
  postSnapshot(
    mint: string,
    snap: TokenSnapshot,
    observedTs: number,
    feed: Feed | null,
    opts: { force: boolean; heartbeatSecs: number; minMoveBps: number; source: "keeper" | "pull" },
  ): Promise<PostOutcome> {
    return this.lock.run(mint, async () => {
      const cfg = this.feedConfig ?? (await this.refreshConfig());
      const now = this.clock.nowSecs();
      const st = this.statusOf(mint);
      st.lastCheckedAt = now;
      const key = new PublicKey(mint);
      const token = this.tracked(mint);
      if (!token) return { kind: "no_price" };
      const q = quoteFrom(snap, key, token.decimals, this.chain.feedProgram, observedTs, this.publisher);
      if (!q.ok) {
        st.lastError = q.reason;
        return { kind: "no_price" };
      }

      const quote = q.signed.quote;
      const band = bandBps(quote.reserveUsdCents, cfg.bandBaseBps, cfg.bandRefTradeUsd);
      const record = (
        kind: PostRecord["kind"],
        at: number,
        signature: string | null,
        mv: number | null,
      ): PostRecord => ({
        kind,
        observedTs,
        at,
        price: quote.price.toString(),
        expo: quote.expo,
        bandBps: band,
        reserveUsdCents: quote.reserveUsdCents.toString(),
        moveBps: mv,
        source: opts.source,
        signature,
      });

      const hasPrice = feed !== null && feed.updates > 0n;
      let moved: number | null = null;
      if (hasPrice && feed) {
        const oldPx = toE18(feed.price, feed.expo) ?? 0n;
        const newPx = toE18(q.signed.quote.price, q.signed.quote.expo) ?? 0n;
        moved = Number(moveBps(oldPx, newPx) > 1_000_000n ? 1_000_000n : moveBps(oldPx, newPx));
        if (observedTs <= Number(feed.observedTs)) return { kind: "skipped", why: "not newer" };

        const sincePost = now - Number(feed.postedTs);
        if (moved > cfg.maxMoveBps && sincePost < cfg.moveCooldownSecs) {
          const until = Number(feed.postedTs) + cfg.moveCooldownSecs;
          st.coolingUntil = until;
          st.coolingMoveBps = moved;
          this.stats.bump(this.stats.heldBack, "PriceJumped");
          this.history.add(mint, record("held", now, null, moved));
          return { kind: "held_back", why: "cooling", moveBps: moved, until };
        }
        if (!opts.force) {
          const age = now - Number(feed.observedTs);
          if (age < opts.heartbeatSecs && moved < opts.minMoveBps) return { kind: "skipped", why: "fresh" };
        }
      }

      if (feed === null) {
        await this.chain.createFeed(key);
        this.stats.feedsCreated += 1;
      }
      try {
        const signature = await this.chain.post(q.signed);
        this.history.add(mint, record("post", this.clock.nowSecs(), signature, moved));
        st.lastPostedAt = now;
        st.lastSignature = signature;
        st.lastError = null;
        st.coolingUntil = null;
        st.coolingMoveBps = null;
        if (opts.source === "keeper") this.stats.keeperPosts += 1;
        else this.stats.pullPosts += 1;
        return { kind: "posted", signature, moveBps: moved };
      } catch (e) {
        const name = e instanceof PostError ? (e.name_ ?? "Unknown") : "Unknown";
        st.lastError = name;
        this.stats.bump(this.stats.refused, name);
        return { kind: "refused", error: name, logs: e instanceof PostError ? e.logs : [] };
      }
    });
  }

  /** One keeper pass over every tracked token. */
  async tick(heartbeatSecs: number, minMoveBps: number) {
    const mints = this.tokens.map((t) => t.mint);
    if (mints.length === 0) return [];
    await this.refreshConfig();
    const prices = await this.readPrices(mints);
    const observedTs = this.clock.nowSecs();
    const feeds = await this.chain.readFeeds(mints.map((m) => new PublicKey(m)));
    const results: { mint: string; outcome: PostOutcome }[] = [];
    for (const mint of mints) {
      const snap = prices.get(mint);
      if (!snap) {
        this.statusOf(mint).lastError = "CoinGecko returned no price";
        results.push({ mint, outcome: { kind: "no_price" } });
        continue;
      }
      try {
        const outcome = await this.postSnapshot(mint, snap, observedTs, feeds.get(mint) ?? null, {
          force: false,
          heartbeatSecs,
          minMoveBps,
          source: "keeper",
        });
        results.push({ mint, outcome });
      } catch (e) {
        this.statusOf(mint).lastError = e instanceof Error ? e.message : "error";
        results.push({ mint, outcome: { kind: "refused", error: "Unknown", logs: [] } });
      }
    }
    return results;
  }

  /** A visitor's pull: fresh CoinGecko read for one token, then post. */
  async pull(mint: string): Promise<PostOutcome> {
    const prices = await this.readPrices([mint]);
    const snap = prices.get(mint);
    if (!snap) return { kind: "no_price" };
    const observedTs = this.clock.nowSecs();
    const feeds = await this.chain.readFeeds([new PublicKey(mint)]);
    return this.postSnapshot(mint, snap, observedTs, feeds.get(mint) ?? null, {
      force: true,
      heartbeatSecs: 0,
      minMoveBps: 0,
      source: "pull",
    });
  }
}
