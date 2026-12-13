import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { bandBps, CONFIG_SIZE, decodeQuote, encodeQuote, FEED_SIZE, toE18 } from "../src/index.js";

// The same file is checked by programs/tailfeed/tests/vectors.rs, so the
// SDK and the program can't drift apart.
const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));

describe("shared vectors", () => {
  for (const v of vectors.quotes) {
    it(`encodes the quote: ${v.name}`, () => {
      const q = {
        programId: new PublicKey(v.program_id),
        mint: new PublicKey(v.mint),
        price: BigInt(v.price),
        expo: v.expo,
        reserveUsdCents: BigInt(v.reserve_usd_cents),
        volume24hUsdCents: BigInt(v.volume_24h_usd_cents),
        lastTradeTs: BigInt(v.last_trade_ts),
        observedTs: BigInt(v.observed_ts),
        decimals: v.decimals,
      };
      const bytes = encodeQuote(q);
      expect(Buffer.from(bytes).toString("hex")).toBe(v.hex);
      expect(decodeQuote(bytes)).toEqual(q);
    });
  }

  it("computes the band like the program", () => {
    for (const v of vectors.band_bps) {
      expect(bandBps(BigInt(v.reserve_usd_cents), v.base_bps, v.ref_trade_usd)).toBe(v.band_bps);
    }
  });

  it("scales prices like the program", () => {
    for (const v of vectors.to_e18) expect(toE18(BigInt(v.price), v.expo)).toBe(BigInt(v.e18));
  });

  it("sizes accounts like the program", () => {
    expect(FEED_SIZE).toBe(vectors.account_sizes.feed);
    expect(CONFIG_SIZE).toBe(vectors.account_sizes.config);
  });
});
