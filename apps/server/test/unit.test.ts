import { Keypair, PublicKey } from "@solana/web3.js";
import { RISK, TAILFEED_PROGRAM_ID, verifySignedQuote } from "@tailfeed/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customCode, errorName, FEED_ERRORS, VAULT_ERRORS } from "../src/chain.js";
import { CoinGeckoError, coinGecko, riskFlagsFrom } from "../src/coingecko.js";
import { quoteFrom } from "../src/quoter.js";
import { KeyedLock, RateLimit } from "../src/ratelimit.js";
import { chooseTokens, pickTokens } from "../src/tokens.js";
import { FakeCoinGecko } from "./fake-coingecko.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("CoinGecko client", () => {
  const fake = new FakeCoinGecko();
  const a = Keypair.generate().publicKey.toBase58();
  beforeAll(async () => {
    await fake.start();
    fake.tokens.set(a, {
      price: "0.0000221450000123",
      reserve: "1258805.371310674803854117228980474681856756208648332640642221587685466679516",
      volume: "138590.481379539",
      symbol: "AAA",
      decimals: 5,
      poolReserve: "900000.5",
    });
  });
  afterAll(() => fake.stop());

  it("reads prices as strings and keeps the reserve exact", async () => {
    const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
    const prices = await cg.tokenPrices([a, Keypair.generate().publicKey.toBase58()]);
    expect(prices.size).toBe(1);
    expect(prices.get(a)?.price).toBe("0.0000221450000123");
    expect(prices.get(a)?.reserveUsd?.startsWith("1258805.3713106748")).toBe(true);
    expect(prices.get(a)?.lastTradeTs).toBeNull();
  });

  it("reports a refused key without echoing it", async () => {
    const cg = coinGecko(fake.base, "x-cg-pro-api-key", "wrong-key-123");
    const err = await cg.tokenPrices([a]).catch((e) => e);
    expect(err).toBeInstanceOf(CoinGeckoError);
    expect(String(err.message)).not.toContain("wrong-key-123");
    expect(err.status).toBe(401);
  });

  it("reads name and decimals for configured tokens", async () => {
    const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
    const info = await cg.tokenInfo([a, Keypair.generate().publicKey.toBase58()]);
    expect(info.size).toBe(1);
    expect(info.get(a)).toEqual({ symbol: "AAA", name: "AAA", decimals: 5, imageUrl: null });
  });

  it("reads the authority and honeypot checks", async () => {
    const c = Keypair.generate().publicKey.toBase58();
    fake.tokens.set(c, {
      price: "1",
      reserve: "1",
      volume: "1",
      symbol: "CCC",
      poolReserve: "1",
      mintAuthority: "no",
      freezeAuthority: "yes",
      isHoneypot: false,
    });
    try {
      const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
      const info = await cg.tokenRisk(c);
      expect(info).toEqual({ mintAuthority: "no", freezeAuthority: "yes", isHoneypot: false });
      expect(riskFlagsFrom(info)).toBe(RISK.FREEZE_AUTHORITY);
      // Token a sets nothing: every check comes back unknown, never as safe.
      expect(riskFlagsFrom(await cg.tokenRisk(a))).toBe(
        RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN,
      );
    } finally {
      fake.tokens.delete(c);
    }
  });

  it("marks missing decimals as unknown, never as zero", async () => {
    const b = Keypair.generate().publicKey.toBase58();
    fake.tokens.set(b, { price: "1", reserve: "1", volume: "1", symbol: "BBB", poolReserve: "50000" });
    try {
      const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
      const pools = await cg.trendingTokens(1);
      expect(pools.find((t) => t.mint === b)?.decimals).toBeNaN();
      expect(pickTokens(pools, 10, 0, 1e9).map((t) => t.mint)).toEqual([a]);
      expect(Number.isNaN((await cg.tokenInfo([b])).get(b)?.decimals)).toBe(true);
    } finally {
      fake.tokens.delete(b);
    }
  });

  it("reads trending pools with their tokens", async () => {
    const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
    const pools = await cg.trendingTokens(2);
    expect(pools).toEqual([
      expect.objectContaining({ mint: a, symbol: "AAA", decimals: 5, poolReserveUsd: 900000.5 }),
    ]);
  });
});

describe("picking tokens", () => {
  const p = (mint: string, poolReserveUsd: number) => ({
    mint,
    symbol: "X",
    name: "X",
    decimals: 6,
    imageUrl: null,
    poolReserveUsd,
    poolName: "X / SOL",
  });
  it("skips majors, duplicates, bad addresses and out-of-range pools", () => {
    const m1 = Keypair.generate().publicKey.toBase58();
    const m2 = Keypair.generate().publicKey.toBase58();
    const m3 = Keypair.generate().publicKey.toBase58();
    const picked = pickTokens(
      [
        p(USDC, 500_000),
        p(m1, 500_000),
        p(m1, 600_000),
        p("not-a-mint", 500_000),
        p(m2, 1_000),
        p(m3, 80_000),
      ],
      10,
      30_000,
      20_000_000,
    );
    expect(picked.map((t) => t.mint)).toEqual([m1, m3]);
  });
  it("skips tokens whose decimals the program would refuse", () => {
    const good = Keypair.generate().publicKey.toBase58();
    const odd = (d: number) => ({ ...p(Keypair.generate().publicKey.toBase58(), 100_000), decimals: d });
    const picked = pickTokens([odd(Number.NaN), odd(19), odd(-1), odd(6.5), p(good, 100_000)], 10, 0, 1e9);
    expect(picked.map((t) => t.mint)).toEqual([good]);
  });
  it("stops at the count", () => {
    const list = Array.from({ length: 5 }, () => p(Keypair.generate().publicKey.toBase58(), 100_000));
    expect(pickTokens(list, 3, 0, 1e9)).toHaveLength(3);
  });
});

describe("risk flags", () => {
  it("counts an authority as live unless CoinGecko says no", () => {
    const f = (m: string | null, fr: string | null, h: boolean | null) =>
      riskFlagsFrom({ mintAuthority: m, freezeAuthority: fr, isHoneypot: h });
    expect(f("no", "No", false)).toBe(0);
    expect(f("yes", "no", false)).toBe(RISK.MINT_AUTHORITY);
    expect(f("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", "no", false)).toBe(RISK.MINT_AUTHORITY);
    expect(f("no", "no", true)).toBe(RISK.HONEYPOT);
    expect(f(null, "no", null)).toBe(RISK.MINT_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN);
    expect(riskFlagsFrom(null)).toBe(
      RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN,
    );
  });
});

describe("quoting", () => {
  it("signs what CoinGecko said, in integers", () => {
    const pub = Keypair.generate();
    const mint = Keypair.generate().publicKey;
    const r = quoteFrom(
      {
        mint: mint.toBase58(),
        price: "0.04127",
        reserveUsd: "2306177.1389",
        volume24hUsd: null,
        marketCapUsd: null,
        lastTradeTs: 1_800_000_000,
      },
      mint,
      6,
      TAILFEED_PROGRAM_ID,
      1_800_000_005,
      pub,
      RISK.FREEZE_AUTHORITY | RISK.HONEYPOT_UNKNOWN,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.signed.quote.price).toBe(4127n);
    expect(r.signed.quote.expo).toBe(-5);
    expect(r.signed.quote.reserveUsdCents).toBe(230_617_713n);
    expect(r.signed.quote.volume24hUsdCents).toBe(0n);
    expect(r.signed.quote.observedTs).toBe(1_800_000_005n);
    expect(r.signed.quote.riskFlags).toBe(RISK.FREEZE_AUTHORITY | RISK.HONEYPOT_UNKNOWN);
    expect(verifySignedQuote(r.signed)).toBe(true);
    expect(new PublicKey(r.signed.publisher).equals(pub.publicKey)).toBe(true);
  });
  it("refuses an unusable price", () => {
    const mint = Keypair.generate().publicKey;
    const r = quoteFrom(
      {
        mint: mint.toBase58(),
        price: "0",
        reserveUsd: null,
        volume24hUsd: null,
        marketCapUsd: null,
        lastTradeTs: null,
      },
      mint,
      6,
      TAILFEED_PROGRAM_ID,
      1,
      Keypair.generate(),
      0,
    );
    expect(r.ok).toBe(false);
  });
});

describe("errors from the chain", () => {
  it("finds the custom code in each form RPCs use", () => {
    expect(customCode({ InstructionError: [1, { Custom: 6007 }] })).toBe(6007);
    expect(customCode(null, ["Program x failed: custom program error: 0x1775"])).toBe(6005);
    expect(customCode(null, ["Error Number: 6002. Error Message: x"])).toBe(6002);
    expect(customCode("nothing")).toBeNull();
    expect(errorName(6007, FEED_ERRORS)).toBe("PriceJumped");
    expect(errorName(6005, VAULT_ERRORS)).toBe("BorrowTooLarge");
    expect(errorName(6007, VAULT_ERRORS)).toBe("PriceMovingFast");
    expect(errorName(6008, VAULT_ERRORS)).toBe("TokenRisk");
    expect(errorName(42, FEED_ERRORS)).toBeNull();
  });
});

describe("rate limits and locks", () => {
  it("limits per key and overall within a minute", () => {
    let t = 0;
    const rl = new RateLimit(2, 3, () => t);
    expect(rl.take("a")).toBe(0);
    expect(rl.take("a")).toBe(0);
    expect(rl.take("a")).toBeGreaterThan(0);
    expect(rl.take("b")).toBe(0);
    expect(rl.take("c")).toBeGreaterThan(0);
    t = 60_000;
    expect(rl.take("a")).toBe(0);
  });
  it("runs tasks for one key in order", async () => {
    const lock = new KeyedLock();
    const order: number[] = [];
    const slow = lock.run("k", async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push(1);
    });
    const fast = lock.run("k", async () => {
      order.push(2);
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual([1, 2]);
  });
});

describe("choosing the full list", () => {
  const pool = (mint: string, reserve: number) => ({
    mint,
    symbol: mint.slice(0, 3),
    name: "",
    decimals: 6,
    imageUrl: null,
    poolReserveUsd: reserve,
    poolName: "",
  });
  const opts = {
    count: 2,
    minReserveUsd: 30_000,
    maxReserveUsd: 1e9,
    thinCount: 2,
    thinMinUsd: 2_000,
    floorUsd: 25_000,
  };

  it("adds thin tokens from new pools under the vault floor, without repeats", () => {
    const m = Array.from({ length: 6 }, () => Keypair.generate().publicKey.toBase58());
    const trending = [
      pool(m[0] as string, 50_000),
      pool(m[1] as string, 900_000),
      pool(m[2] as string, 70_000),
    ];
    const fresh = [
      pool(m[0] as string, 10_000), // already picked
      pool(m[3] as string, 1_000), // below the thin minimum
      pool(m[4] as string, 8_000),
      pool(m[5] as string, 26_000), // above the floor
    ];
    expect(chooseTokens(trending, fresh, opts).map((t) => t.mint)).toEqual([m[0], m[1], m[4]]);
    expect(chooseTokens(trending, fresh, { ...opts, thinCount: 0 })).toHaveLength(2);
  });
});
