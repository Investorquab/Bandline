import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  bandBps,
  type Feed,
  type Config as FeedConfig,
  moveBps,
  postInstructions,
  toE18,
} from "@tailfeed/sdk";
import type { Chain } from "./chain.js";
import { customCode, errorName, failedInstruction, PostError, VAULT_ERRORS, vaultLines } from "./chain.js";
import { type CoinGeckoClient, riskFlagsFrom, type TokenSnapshot } from "./coingecko.js";
import { History, type PostRecord } from "./history.js";
import { quoteFrom } from "./quoter.js";
import { KeyedLock, RateLimit, SingleFlight } from "./ratelimit.js";
import { emptyStatus, type MintStatus, Stats } from "./state.js";
import type { TrackedToken } from "./tokens.js";

export type PostOutcome =
  | { kind: "posted"; signature: string; moveBps: number | null; vaultLogs?: string[] }
  | { kind: "vault_refused"; reason: string; logs: string[] }
  | { kind: "skipped"; why: string }
  | { kind: "held_back"; why: "cooling"; moveBps: number; until: number }
  | { kind: "refused"; error: string; logs: string[] }
  | { kind: "no_price" };

export type Fresh =
  { kind: "price"; snap: TokenSnapshot & { readAt: number } } | { kind: "none" } | { kind: "busy" };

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
  private readonly pullFlight = new SingleFlight<PostOutcome>();
  private readonly priceFlight = new SingleFlight<Fresh>();
  private onDemandReads: RateLimit;
  /** The CoinGecko read time of each token's last post: a read no newer can't be posted again. */
  private readonly postedObserved = new Map<string, number>();
  feedConfig: FeedConfig | null = null;
  /** A token posted this recently is not posted again for a visitor. */
  pullGapSecs = 20;
  /** Pulls and quotes for the same token share a CoinGecko read this recent. */
  priceCacheSecs = 5;
  /** When on-demand reads run out, a read this recent is still served. */
  staleServeSecs = 30;
  /** Authorities rarely change, so each token's risk flags are read this often. */
  riskCacheSecs = 6 * 3600;
  /** After a failed risk read, wait this long before trying that token again. */
  riskRetrySecs = 600;
  /** Each token's latest risk flags and when they were read. */
  readonly risk = new Map<string, { flags: number; readAt: number; ok: boolean }>();
  private readonly riskFlight = new SingleFlight<number>();

  constructor(
    readonly chain: Chain,
    readonly cg: CoinGeckoClient,
    readonly publisher: import("@solana/web3.js").Keypair,
    public tokens: TrackedToken[],
    readonly clock: Clock = systemClock,
    readonly history: History = new History(),
    /** CoinGecko reads per hour for pulls and quotes; the keeper's reads are not counted. */
    onDemandReadsPerHour = 300,
  ) {
    this.onDemandReads = new RateLimit(
      Number.POSITIVE_INFINITY,
      onDemandReadsPerHour,
      () => this.clock.nowSecs() * 1000,
      3_600_000,
    );
  }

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
    if (!c) throw new Error("Bandline is not initialized on this cluster (run the init script)");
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
   * The risk flags to sign with a token's next quote, from CoinGecko's
   * token info. Read at most every `riskCacheSecs`; when the read fails the
   * flags say "unknown", which a lender may treat as it likes, and posting
   * goes on.
   */
  riskFor(mint: string): Promise<number> {
    const now = this.clock.nowSecs();
    const cached = this.risk.get(mint);
    if (cached && now - cached.readAt < (cached.ok ? this.riskCacheSecs : this.riskRetrySecs)) {
      return Promise.resolve(cached.flags);
    }
    return this.riskFlight.run(mint, async () => {
      this.stats.coinGeckoCalls += 1;
      try {
        const flags = riskFlagsFrom(await this.cg.tokenRisk(mint));
        this.risk.set(mint, { flags, readAt: this.clock.nowSecs(), ok: true });
        return flags;
      } catch {
        this.stats.coinGeckoErrors += 1;
        // Keep flags we already have; with none, say every check is unknown.
        const flags = cached?.flags ?? riskFlagsFrom(null);
        this.risk.set(mint, { flags, readAt: this.clock.nowSecs(), ok: false });
        return flags;
      }
    });
  }

  /**
   * The latest CoinGecko read for one token, for a pull or a quote. Reads
   * a few seconds old are shared, callers at the same moment share one
   * read, and on-demand reads have an hourly budget so a flood of
   * visitors can't use up the API key.
   */
  async priceFor(mint: string): Promise<Fresh> {
    const now = this.clock.nowSecs();
    const latest = this.latest.get(mint);
    const cached = latest && latest.readAt > (this.postedObserved.get(mint) ?? -1) ? latest : undefined;
    if (cached && now - cached.readAt < this.priceCacheSecs) return { kind: "price", snap: cached };
    return this.priceFlight.run(mint, async () => {
      if (this.onDemandReads.take("all")) {
        if (cached && now - cached.readAt < this.staleServeSecs) return { kind: "price", snap: cached };
        return { kind: "busy" };
      }
      const prices = await this.readPrices([mint]);
      const snap = this.latest.get(mint);
      return prices.has(mint) && snap ? { kind: "price", snap } : { kind: "none" };
    });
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
    opts: {
      force: boolean;
      heartbeatSecs: number;
      minMoveBps: number;
      source: "keeper" | "pull";
      /** Instructions to run after the post, in the same transaction. */
      then?: TransactionInstruction[];
    },
  ): Promise<PostOutcome> {
    return this.lock.run(mint, async () => {
      const cfg = this.feedConfig ?? (await this.refreshConfig());
      const now = this.clock.nowSecs();
      const st = this.statusOf(mint);
      st.lastCheckedAt = now;
      const key = new PublicKey(mint);
      const token = this.tracked(mint);
      if (!token) return { kind: "no_price" };
      const riskFlags = await this.riskFor(mint);
      const q = quoteFrom(
        snap,
        key,
        token.decimals,
        this.chain.feedProgram,
        observedTs,
        this.publisher,
        riskFlags,
      );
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
      const then = opts.then ?? [];
      if (then.length > 0) {
        // Try the whole transaction first: if the instructions after the post would
        // refuse, say so without paying for a transaction that fails.
        const post = postInstructions(q.signed, this.chain.feedProgram);
        const sim = await this.chain.simulate([...post, ...then]);
        const at = failedInstruction(sim.err);
        if (sim.err && at !== null && at >= post.length) {
          return {
            kind: "vault_refused",
            reason: errorName(customCode(sim.err, sim.logs), VAULT_ERRORS) ?? "Unknown",
            logs: vaultLines(sim.logs),
          };
        }
      }
      try {
        const signature = await this.chain.post(q.signed, then);
        this.history.add(mint, record("post", this.clock.nowSecs(), signature, moved));
        st.lastPostedAt = now;
        this.postedObserved.set(mint, observedTs);
        st.lastSignature = signature;
        st.lastError = null;
        st.coolingUntil = null;
        st.coolingMoveBps = null;
        if (opts.source === "keeper") this.stats.keeperPosts += 1;
        else this.stats.pullPosts += 1;
        if (then.length === 0) return { kind: "posted", signature, moveBps: moved };
        const vaultLogs = vaultLines(await this.chain.logsOf(signature).catch(() => []));
        return { kind: "posted", signature, moveBps: moved, vaultLogs };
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

  /**
   * A visitor's pull: a CoinGecko read for one token, then a post. Pulls
   * for the same token at the same moment share one transaction, and a
   * token posted in the last `pullGapSecs` is not posted again.
   */
  pull(mint: string): Promise<PostOutcome> {
    return this.pullFlight.run(mint, () => this.pullWith(mint, []));
  }

  /**
   * A fresh price and the demo vault's borrow check in one transaction: the
   * Ed25519 check, the post, then the vault reading the feed it just wrote.
   */
  pullAndBorrow(mint: string, amount: bigint, borrowCents: bigint): Promise<PostOutcome> {
    return this.pullWith(mint, [this.chain.borrowCheckIx(new PublicKey(mint), amount, borrowCents)]);
  }

  private pullWith(mint: string, then: TransactionInstruction[]): Promise<PostOutcome> {
    return (async () => {
      const last = this.statusOf(mint).lastPostedAt;
      const since = last === null ? null : this.clock.nowSecs() - last;
      if (since !== null && since < this.pullGapSecs) {
        return { kind: "skipped", why: `it was posted ${since} s ago` };
      }
      const fresh = await this.priceFor(mint);
      if (fresh.kind === "busy") return { kind: "skipped", why: "CoinGecko reads are at their hourly limit" };
      if (fresh.kind === "none") return { kind: "no_price" };
      const feeds = await this.chain.readFeeds([new PublicKey(mint)]);
      return this.postSnapshot(mint, fresh.snap, fresh.snap.readAt, feeds.get(mint) ?? null, {
        force: true,
        heartbeatSecs: 0,
        minMoveBps: 0,
        source: "pull",
        then,
      });
    })();
  }
}
