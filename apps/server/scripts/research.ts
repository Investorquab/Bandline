/**
 * Research behind the README's "What we measured": real CoinGecko data for
 * the tokens Bandline tracks, replayed through Bandline's own rules.
 *
 *   COINGECKO_API_KEY=... DATA_DIR=/var/lib/tailfeed pnpm --filter @tailfeed/server research > research.json
 *
 * For each tracked token it reads the token's pools, about 3.5 days of
 * 5-minute candles for its deepest pool, and its market cap, then:
 * - counts 5-minute moves over 30% (the program's step limit);
 * - replays every candle through the on-chain average (30-minute time
 *   constant, one post counts as 5 minutes at most) and the vault's limits
 *   (20% from the average, the band from the pool's reserve), and compares
 *   how far a lender reading the raw price would revalue collateral with how
 *   far Bandline's cautious price moves;
 * - measures how much could be sold before the price falls 5%, and what a
 *   $100,000 position would sell for, next to the market cap.
 *
 * The key is read from the environment and only sent in the request header.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bandBps,
  EMA_MAX_STEP_SECS,
  EMA_TIME_CONSTANT_SECS,
  emaStep,
  exitValueCents,
  moveBps,
} from "@tailfeed/sdk";
import { DEFAULT_GUARDS } from "../src/guards.js";

const base = (process.env.COINGECKO_BASE_URL || "https://pro-api.coingecko.com/api/v3").replace(/\/+$/, "");
const header = process.env.COINGECKO_KEY_HEADER || "x-cg-pro-api-key";
const key = process.env.COINGECKO_API_KEY ?? "";
const dataDir = process.env.DATA_DIR || "./data";
if (!key) throw new Error("Set COINGECKO_API_KEY");

const STEP_LIMIT_BPS = 3_000n;
const VAULT_MAX_GAP_BPS = 2_000n;

type Token = { mint: string; symbol: string; decimals: number };
const tokens: Token[] = JSON.parse(readFileSync(join(dataDir, "tokens.json"), "utf8"));

let calls = 0;
async function get(path: string): Promise<unknown> {
  calls += 1;
  await new Promise((r) => setTimeout(r, 300));
  const res = await fetch(`${base}${path}`, { headers: { [header]: key, accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} on ${path.split("?")[0]}`);
  return res.json();
}

/** A decimal string as an 18-decimal integer, without going through a float. */
function e18(text: string | number): bigint {
  const s = String(text);
  const m = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(s);
  if (!m) return 0n;
  const [, int = "", frac = "", exp = "0"] = m;
  const shift = Number(exp);
  let digits = `${int}${frac}`.replace(/^0+(?=\d)/, "") || "0";
  let places = frac.length - shift;
  if (places < 0) {
    digits += "0".repeat(-places);
    places = 0;
  }
  const scaled =
    places <= 18
      ? BigInt(digits) * 10n ** BigInt(18 - places)
      : BigInt(digits.slice(0, digits.length - (places - 18)) || "0");
  return scaled;
}

const ratio = (a: bigint, b: bigint) => (b === 0n ? 0 : Number((a * 1_000_000n) / b) / 1_000_000);

async function study(t: Token, marketCapUsd: number | null, totalReserveUsd: number | null) {
  const pools = (await get(`/onchain/networks/solana/tokens/${t.mint}/pools?page=1`)) as {
    data?: {
      attributes?: { address?: string; reserve_in_usd?: string; dex_id?: string };
      relationships?: { dex?: { data?: { id?: string } } };
    }[];
  };
  const list = (pools.data ?? [])
    .map((p) => ({
      address: p.attributes?.address ?? "",
      reserveUsd: Number(p.attributes?.reserve_in_usd ?? 0),
      dex: p.relationships?.dex?.data?.id ?? "",
    }))
    .filter((p) => p.address);
  const deep = list.filter((p) => p.reserveUsd >= 5_000);
  const main = [...list].sort((a, b) => b.reserveUsd - a.reserveUsd)[0];
  if (!main) return { symbol: t.symbol, mint: t.mint, error: "no pools" };

  const ohlcv = (await get(
    `/onchain/networks/solana/pools/${main.address}/ohlcv/minute?aggregate=5&limit=1000&currency=usd&token=${t.mint}`,
  )) as { data?: { attributes?: { ohlcv_list?: number[][] } } };
  const candles = (ohlcv.data?.attributes?.ohlcv_list ?? [])
    .map((c) => ({ ts: Number(c[0]), close: e18(c[4] ?? 0) }))
    .filter((c) => c.close > 0n)
    .sort((a, b) => a.ts - b.ts);

  const reserveCents = BigInt(Math.round((totalReserveUsd ?? main.reserveUsd) * 100));
  const band = BigInt(bandBps(reserveCents, DEFAULT_GUARDS.bandBaseBps, DEFAULT_GUARDS.bandRefTradeUsd));
  const low = (px: bigint) => (px * (10_000n - band)) / 10_000n;

  let ema = 0n;
  let prevTs = 0;
  let prevClose = 0n;
  let prevCautious: bigint | null = null;
  let jumpsUp = 0;
  let jumpsDown = 0;
  let refused = 0;
  let biggestUp = 0;
  const upJumps: { at: number; spotRise: number; cautiousRise: number | null; refused: boolean }[] = [];
  for (const c of candles) {
    if (ema === 0n) {
      ema = c.close;
    } else {
      ema = emaStep(ema, c.close, Math.min(EMA_MAX_STEP_SECS, c.ts - prevTs), EMA_TIME_CONSTANT_SECS);
    }
    const gap = moveBps(ema, c.close);
    const isRefused = gap > VAULT_MAX_GAP_BPS;
    if (isRefused) refused += 1;
    const cautious = isRefused
      ? null
      : (() => {
          const a = low(c.close);
          const b = low(ema);
          // biome-ignore lint/complexity/useMathMinMax: Math.min does not take bigints
          return a < b ? a : b;
        })();
    if (prevClose > 0n) {
      const mv = moveBps(prevClose, c.close);
      if (mv > STEP_LIMIT_BPS) {
        if (c.close > prevClose) {
          jumpsUp += 1;
          const spotRise = ratio(c.close, prevClose);
          biggestUp = Math.max(biggestUp, spotRise);
          upJumps.push({
            at: c.ts,
            spotRise,
            cautiousRise: cautious !== null && prevCautious ? ratio(cautious, prevCautious) : null,
            refused: isRefused,
          });
        } else jumpsDown += 1;
      }
    }
    prevTs = c.ts;
    prevClose = c.close;
    if (cautious !== null) prevCautious = cautious;
  }

  const reserveUsd = totalReserveUsd ?? main.reserveUsd;
  // Selling until a constant-product pool's price is 5% lower takes (1/sqrt(0.95) - 1) of one side.
  const sellableBefore5pct = Math.round((reserveUsd / 2) * (1 / Math.sqrt(0.95) - 1));
  const position = 100_000_00n;
  const exit100k = Number(exitValueCents(position, BigInt(Math.round(reserveUsd * 100)))) / 100;
  return {
    symbol: t.symbol,
    mint: t.mint,
    pools: list.length,
    poolsOver5k: deep.length,
    mainPool: { address: main.address, dex: main.dex, reserveUsd: Math.round(main.reserveUsd) },
    totalReserveUsd: Math.round(reserveUsd),
    marketCapUsd: marketCapUsd === null ? null : Math.round(marketCapUsd),
    sellableBefore5pctUsd: sellableBefore5pct,
    exitOf100kUsd: Math.round(exit100k),
    bandBps: Number(band),
    candles: candles.length,
    fromTs: candles[0]?.ts ?? null,
    toTs: candles.at(-1)?.ts ?? null,
    jumpsOver30pctUp: jumpsUp,
    jumpsOver30pctDown: jumpsDown,
    biggestFiveMinuteRise: biggestUp,
    candlesRefusedMovingFast: refused,
    upJumps,
  };
}

async function main() {
  const mints = tokens.map((t) => t.mint);
  const price = (await get(
    `/onchain/simple/networks/solana/token_price/${mints.join(",")}?include_market_cap=true&include_total_reserve_in_usd=true`,
  )) as { data?: { attributes?: Record<string, Record<string, string | null> | undefined> } };
  const a = price.data?.attributes ?? {};
  const num = (field: string, mint: string) => {
    const v = a[field]?.[mint];
    return v === undefined || v === null || v === "" ? null : Number(v);
  };
  const results = [];
  for (const t of tokens) {
    try {
      results.push(await study(t, num("market_cap_usd", t.mint), num("total_reserve_in_usd", t.mint)));
    } catch (e) {
      results.push({ symbol: t.symbol, mint: t.mint, error: e instanceof Error ? e.message : "error" });
    }
  }
  const ok = results.filter(
    (r): r is Exclude<typeof r, { error: string }> & { upJumps: unknown[] } => !("error" in r),
  );
  const ups = ok.flatMap(
    (r) => (r as { upJumps: { spotRise: number; cautiousRise: number | null; refused: boolean }[] }).upJumps,
  );
  const summary = {
    readAt: new Date().toISOString(),
    coinGeckoCalls: calls,
    tokens: results.length,
    studied: ok.length,
    candles: ok.reduce((s, r) => s + (r as { candles: number }).candles, 0),
    singlePoolTokens: ok.filter((r) => (r as { poolsOver5k: number }).poolsOver5k <= 1).length,
    jumpsOver30pctUp: ups.length,
    jumpsOver30pctDown: ok.reduce((s, r) => s + (r as { jumpsOver30pctDown: number }).jumpsOver30pctDown, 0),
    upJumpsRefusedByVault: ups.filter((u) => u.refused).length,
    medianSpotRiseOnUpJump: median(ups.map((u) => u.spotRise)),
    medianCautiousRiseOnUpJumpWhenLending: median(
      ups.filter((u) => u.cautiousRise !== null).map((u) => u.cautiousRise as number),
    ),
  };
  process.stdout.write(`${JSON.stringify({ summary, results }, null, 2)}\n`);
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
