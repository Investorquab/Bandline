import type { AddressInfo } from "node:net";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { type Config, RISK, TAILFEED_PROGRAM_ID, TAILVAULT_PROGRAM_ID } from "@tailfeed/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ApiOptions, createApi } from "../src/api.js";
import type { Chain } from "../src/chain.js";
import type { CoinGeckoClient, TokenSnapshot } from "../src/coingecko.js";
import { Feeder } from "../src/feeder.js";
import { RateLimit } from "../src/ratelimit.js";
import type { TrackedToken } from "../src/tokens.js";

// Attempts to spend the relayer's SOL, the CoinGecko credits and the RPC
// quota through the public API. A stub chain and a stub CoinGecko count
// what each request costs.

const publisher = Keypair.generate();

function stubChain() {
  const counts = { posts: 0, feedReads: 0 };
  const config: Config = {
    admin: Keypair.generate().publicKey,
    publisher: publisher.publicKey,
    bump: 255,
    maxQuoteAgeSecs: 60,
    maxMoveBps: 3000,
    moveCooldownSecs: 300,
    bandBaseBps: 25,
    bandRefTradeUsd: 1000,
  } as Config;
  const chain = {
    feedProgram: TAILFEED_PROGRAM_ID,
    vaultProgram: TAILVAULT_PROGRAM_ID,
    async readConfig() {
      return config;
    },
    async readFeeds(mints: PublicKey[]) {
      counts.feedReads += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Map(mints.map((m) => [m.toBase58(), null]));
    },
    async createFeed() {
      return "created";
    },
    async post() {
      counts.posts += 1;
      await new Promise((r) => setTimeout(r, 20));
      return `sig${counts.posts}`;
    },
  };
  return { chain: chain as unknown as Chain, counts };
}

function stubCoinGecko() {
  const counts = { priceCalls: 0, riskCalls: 0 };
  const cg = {
    async tokenRisk() {
      counts.riskCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { mintAuthority: "no", freezeAuthority: "no", isHoneypot: false };
    },
    async tokenPrices(mints: string[]) {
      counts.priceCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Map<string, TokenSnapshot>(
        mints.map((m) => [
          m,
          {
            mint: m,
            price: "0.04127",
            reserveUsd: "2306177.13",
            volume24hUsd: "1000",
            marketCapUsd: null,
            lastTradeTs: null,
          },
        ]),
      );
    },
  };
  return { cg: cg as unknown as CoinGeckoClient, counts };
}

const token = (): TrackedToken => ({
  mint: Keypair.generate().publicKey.toBase58(),
  symbol: "TST",
  name: "Test",
  decimals: 6,
  imageUrl: null,
});

describe("abuse of the public API", () => {
  let server: ReturnType<typeof createApi>;
  let base = "";
  let chainCounts: { posts: number; feedReads: number };
  let cgCounts: { priceCalls: number; riskCalls: number };
  let tokens: TrackedToken[];
  const clock = { t: 1_800_000_000, nowSecs: () => clock.t };

  async function open(extra: Partial<ApiOptions> = {}) {
    const c = stubChain();
    const g = stubCoinGecko();
    chainCounts = c.counts;
    cgCounts = g.counts;
    tokens = [token(), token()];
    const feeder = new Feeder(c.chain, g.cg, publisher, tokens, clock);
    server = createApi({
      feeder,
      trustProxy: true,
      webDist: "",
      pullsPerIpPerMin: 6,
      pullsPerMin: 60,
      cluster: "localnet",
      ...extra,
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  beforeEach(() => {
    clock.t = 1_800_000_000;
  });
  afterEach(() => {
    server?.close();
  });

  const pull = (mint: string, ip: string) =>
    fetch(`${base}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ mint }),
    });

  it("a burst of pulls for one token from many addresses sends one transaction", async () => {
    await open();
    const mint = tokens[0]?.mint ?? "";
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => pull(mint, `10.0.0.${i}`)));
    expect(res.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(chainCounts.posts).toBe(1);
    expect(cgCounts.priceCalls).toBe(1);
  });

  it("pulls again only after the gap", async () => {
    await open();
    const mint = tokens[0]?.mint ?? "";
    expect((await pull(mint, "10.0.0.1")).status).toBe(200);
    clock.t += 10;
    const early = await pull(mint, "10.0.0.2");
    expect(early.status).toBe(409);
    expect(((await early.json()) as { outcome: { kind: string } }).outcome.kind).toBe("skipped");
    expect(chainCounts.posts).toBe(1);
    clock.t += 15;
    expect((await pull(mint, "10.0.0.3")).status).toBe(200);
    expect(chainCounts.posts).toBe(2);
    // The authority checks are read once and reused for hours.
    expect(cgCounts.riskCalls).toBe(1);
  });

  it("stops pulls at the hourly cap", async () => {
    await open({ pullsPerHour: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      clock.t += 60;
      statuses.push((await pull(tokens[i % 2]?.mint ?? "", `10.0.1.${i}`)).status);
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(3);
    expect(chainCounts.posts).toBe(3);
  });

  it("does not give a new allowance to a made-up forwarded address", async () => {
    await open({ pullsPerIpPerMin: 2 });
    const mint = tokens[0]?.mint ?? "";
    // The proxy appends the real address; the client controls everything before it.
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${base}/api/quote?mint=${mint}`, {
        headers: { "x-forwarded-for": `203.0.113.${i}, 198.51.100.7` },
      });
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(4);
    expect(statuses.filter((s) => s === 429)).toHaveLength(4);
  });

  it("serves a burst of quotes for one token from one CoinGecko read", async () => {
    await open();
    const mint = tokens[0]?.mint ?? "";
    const res = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fetch(`${base}/api/quote?mint=${mint}`, { headers: { "x-forwarded-for": `10.0.2.${i}` } }),
      ),
    );
    expect(res.filter((r) => r.status === 200).length).toBeGreaterThan(0);
    expect(cgCounts.priceCalls).toBe(1);
    expect(cgCounts.riskCalls).toBe(1);
  });

  it("serves a burst of feed list requests from one chain read", async () => {
    await open();
    const res = await Promise.all(Array.from({ length: 50 }, () => fetch(`${base}/api/feeds`)));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(chainCounts.feedReads).toBe(1);
  });
  it("stops reading CoinGecko for visitors at the hourly budget", async () => {
    const c = stubChain();
    const g = stubCoinGecko();
    const t = token();
    const feeder = new Feeder(c.chain, g.cg, publisher, [t], clock, undefined, 2);
    expect((await feeder.priceFor(t.mint)).kind).toBe("price");
    clock.t += 10;
    expect((await feeder.priceFor(t.mint)).kind).toBe("price");
    clock.t += 10;
    // Budget used: a read 10 s old is still served.
    expect((await feeder.priceFor(t.mint)).kind).toBe("price");
    clock.t += 60;
    expect((await feeder.priceFor(t.mint)).kind).toBe("busy");
    expect(g.counts.priceCalls).toBe(2);
  });
});

describe("risk reads", () => {
  it("posts with unknown flags when the risk read fails, and keeps known flags after", async () => {
    const c = stubChain();
    const g = stubCoinGecko();
    let fail = true;
    const cg = {
      ...g.cg,
      async tokenRisk() {
        if (fail) throw new Error("down");
        return { mintAuthority: "yes", freezeAuthority: "no", isHoneypot: false };
      },
    } as unknown as CoinGeckoClient;
    const clock = { t: 1_800_000_000, nowSecs: () => clock.t };
    const t = token();
    const feeder = new Feeder(c.chain, cg, publisher, [t], clock);
    expect(await feeder.riskFor(t.mint)).toBe(
      RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN,
    );
    fail = false;
    // A failed read is retried after ten minutes, not on every post.
    clock.t += 60;
    expect(await feeder.riskFor(t.mint)).toBe(
      RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN,
    );
    clock.t += 600;
    expect(await feeder.riskFor(t.mint)).toBe(RISK.MINT_AUTHORITY);
    // Six hours later a failed read keeps what was known.
    fail = true;
    clock.t += 6 * 3600;
    expect(await feeder.riskFor(t.mint)).toBe(RISK.MINT_AUTHORITY);
  });
});

describe("shared reads", () => {
  it("does not reuse a read that was already posted", async () => {
    const c = stubChain();
    const g = stubCoinGecko();
    const t = token();
    const clock = { t: 1_800_000_000, nowSecs: () => clock.t };
    const feeder = new Feeder(c.chain, g.cg, publisher, [t], clock);
    expect((await feeder.pull(t.mint)).kind).toBe("posted");
    clock.t += 1;
    const q = await feeder.priceFor(t.mint);
    expect(q.kind === "price" && q.snap.readAt).toBe(clock.t);
    expect(g.counts.priceCalls).toBe(2);
  });
});

describe("rate windows", () => {
  it("counts over an hour when asked", () => {
    let t = 0;
    const hourly = new RateLimit(Number.POSITIVE_INFINITY, 2, () => t, 3_600_000);
    expect(hourly.take("a")).toBe(0);
    t += 59 * 60_000;
    expect(hourly.take("b")).toBe(0);
    expect(hourly.take("c")).toBeGreaterThan(0);
    t += 2 * 60_000;
    expect(hourly.take("c")).toBe(0);
  });
});
