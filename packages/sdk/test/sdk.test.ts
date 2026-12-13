import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import {
  check,
  collateralValueCents,
  DISC,
  decodeConfig,
  decodeFeed,
  ED25519_PROGRAM_ID,
  ed25519Data,
  FEED_SIZE,
  formatE18,
  moveBps,
  postInstructions,
  priceFromDecimal,
  type Quote,
  signQuote,
  TAILFEED_PROGRAM_ID,
  toE18,
  usdToCents,
  VAULT_POLICY,
  verifySignedQuote,
} from "../src/index.js";

// Reserve strings as CoinGecko returned them on 13 Dec 2026 (trimmed).
const BONK_RESERVE = "1258805.37131067480385411722898047468185675620864833264064222158768546667951603591566";
const WIF_RESERVE = "2305990.919368449452594237446984275065929216121739728035589148814320005902757865";

describe("decimal strings", () => {
  it("reads long CoinGecko reserves as cents without floats", () => {
    expect(usdToCents(BONK_RESERVE)).toBe(125_880_537n);
    expect(usdToCents(WIF_RESERVE)).toBe(230_599_091n);
    expect(usdToCents("173591.019261704")).toBe(17_359_101n);
    expect(usdToCents("0")).toBe(0n);
    expect(usdToCents("0.009")).toBe(0n);
    expect(usdToCents("12")).toBe(1_200n);
    expect(usdToCents("1.5e3")).toBe(150_000n);
    expect(usdToCents("abc")).toBeNull();
    expect(usdToCents("-5")).toBeNull();
    expect(usdToCents("")).toBeNull();
  });

  it("turns prices into a mantissa and exponent", () => {
    expect(priceFromDecimal("0.04127")).toEqual({ price: 4127n, expo: -5 });
    expect(priceFromDecimal("0.0000221450000123456789")).toEqual({ price: 221450000123n, expo: -16 });
    expect(priceFromDecimal("1.234")).toEqual({ price: 1234n, expo: -3 });
    expect(priceFromDecimal("1200")).toEqual({ price: 1200n, expo: 0 });
    expect(priceFromDecimal("2.2145e-5")).toEqual({ price: 22145n, expo: -9 });
    expect(priceFromDecimal("0")).toBeNull();
    expect(priceFromDecimal("-1")).toBeNull();
    expect(priceFromDecimal("1e-40")).toBeNull();
    expect(priceFromDecimal("nan")).toBeNull();
  });
});

describe("math", () => {
  it("measures moves and saturates on zero", () => {
    expect(moveBps(100n, 150n)).toBe(5_000n);
    expect(moveBps(100n, 71n)).toBe(2_900n);
    expect(moveBps(0n, 1n)).toBe((1n << 64n) - 1n);
  });
  it("rejects out-of-range exponents", () => {
    expect(toE18(1n, 1)).toBeNull();
    expect(toE18(1n, -31)).toBeNull();
  });
  it("formats tiny prices readably", () => {
    expect(formatE18(41_270_000_000_000_000n)).toBe("0.04127");
    expect(formatE18(22_145_000_000_000n)).toBe("0.00002214");
    expect(formatE18(1_234_500_000_000_000_000n)).toBe("1.234");
  });
});

const MINT = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");

function sampleQuote(): Quote {
  return {
    programId: TAILFEED_PROGRAM_ID,
    mint: MINT,
    price: 4_127_000n,
    expo: -8,
    reserveUsdCents: 100_000_000n,
    volume24hUsdCents: 0n,
    lastTradeTs: 1_800_000_000n,
    observedTs: 1_800_000_003n,
    decimals: 5,
  };
}

describe("signing", () => {
  it("signs a quote and builds the two post instructions", () => {
    const kp = Keypair.generate();
    const signed = signQuote(sampleQuote(), kp.secretKey);
    expect(verifySignedQuote(signed)).toBe(true);
    expect(Buffer.from(signed.publisher)).toEqual(kp.publicKey.toBuffer());

    const [check, post] = postInstructions(signed);
    expect(check?.programId.equals(ED25519_PROGRAM_ID)).toBe(true);
    expect(post?.programId.equals(TAILFEED_PROGRAM_ID)).toBe(true);
    expect([...(post?.data ?? [])]).toEqual([...DISC.postUpdate]);
  });

  it("puts every piece inside the check and points nowhere else", () => {
    const kp = nacl.sign.keyPair();
    const msg = new Uint8Array([1, 2, 3]);
    const sig = nacl.sign.detached(msg, kp.secretKey);
    const d = ed25519Data(kp.publicKey, sig, msg);
    const v = new DataView(d.buffer);
    expect(d[0]).toBe(1);
    expect([2, 4, 6, 8, 10, 12, 14].map((o) => v.getUint16(o, true))).toEqual([
      48, 0xffff, 16, 0xffff, 112, 3, 0xffff,
    ]);
    expect(nacl.sign.detached.verify(d.slice(112), d.slice(48, 112), d.slice(16, 48))).toBe(true);
  });

  it("refuses a tampered quote", () => {
    const kp = Keypair.generate();
    const signed = signQuote(sampleQuote(), kp.secretKey);
    signed.message[80] = 0;
    expect(verifySignedQuote(signed)).toBe(false);
  });
});

function feedBytes(over: Partial<Record<string, bigint | number>> = {}): Uint8Array {
  const f = {
    price: 4_127_000n,
    expo: -8,
    band: 45,
    reserve: 100_000_000n,
    observed: 1_800_000_000n,
    updates: 1n,
    ...over,
  };
  const b = new Uint8Array(FEED_SIZE);
  const v = new DataView(b.buffer);
  b.set(DISC.feedAccount, 0);
  b.set(MINT.toBytes(), 8);
  v.setBigUint64(40, BigInt(f.price), true);
  v.setInt32(48, Number(f.expo), true);
  v.setUint32(52, Number(f.band), true);
  v.setBigUint64(56, BigInt(f.reserve), true);
  v.setBigInt64(80, BigInt(f.observed), true);
  v.setBigUint64(104, BigInt(f.updates), true);
  b[112] = 6;
  b[113] = 254;
  expect(b.length).toBe(114);
  return b;
}

describe("feed and reader", () => {
  it("decodes a feed account", () => {
    const f = decodeFeed(feedBytes());
    expect(f.mint.equals(MINT)).toBe(true);
    expect(f.price).toBe(4_127_000n);
    expect(f.bandBps).toBe(45);
    expect(f.observedTs).toBe(1_800_000_000n);
    expect(f.updates).toBe(1n);
    expect(f.decimals).toBe(6);
    expect(f.bump).toBe(254);
  });

  it("refuses an account that is not a feed", () => {
    const b = feedBytes();
    b[0] = 0;
    expect(() => decodeFeed(b)).toThrow();
    expect(() => decodeConfig(new Uint8Array(10))).toThrow();
  });

  it("applies the vault policy like the program", () => {
    const now = 1_800_000_000;
    const ok = check(decodeFeed(feedBytes()), now + 10, VAULT_POLICY);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.view.lowE18).toBe(41_084_285_000_000_000n);
      // Same numbers as programs/tailvault/tests/check_borrow.rs.
      const value = collateralValueCents(100_000_000_000n, 6, ok.view.lowE18);
      expect(value).toBe(410_842n);
      expect((value * 4_000n) / 10_000n).toBe(164_336n);
    }
    expect(check(decodeFeed(feedBytes({ updates: 0n })), now, VAULT_POLICY)).toEqual({
      ok: false,
      refusal: { kind: "never_posted" },
    });
    expect(check(decodeFeed(feedBytes()), now + 121, VAULT_POLICY)).toEqual({
      ok: false,
      refusal: { kind: "stale", ageSecs: 121 },
    });
    expect(check(decodeFeed(feedBytes({ reserve: 2_400_000n })), now, VAULT_POLICY)).toEqual({
      ok: false,
      refusal: { kind: "thin_liquidity", reserveUsd: 24_000 },
    });
    expect(check(decodeFeed(feedBytes({ band: 2_025 })), now, VAULT_POLICY)).toEqual({
      ok: false,
      refusal: { kind: "band_too_wide", bandBps: 2_025 },
    });
  });
});
