import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { MAX_DECIMALS } from "@tailfeed/sdk";
import type { PoolToken } from "./coingecko.js";

export interface TrackedToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
}

/** Big, liquid or pegged tokens that are not the point of a long-tail feed. */
export const SKIP_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
]);

/** Decimals the program accepts. CoinGecko leaves them out for some tokens. */
export function validDecimals(d: unknown): d is number {
  return typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= MAX_DECIMALS;
}

export function isMint(s: string): boolean {
  try {
    return new PublicKey(s).toBase58() === s;
  } catch {
    return false;
  }
}

/** Picks distinct long-tail tokens from trending pools, in trending order. */
export function pickTokens(pools: PoolToken[], count: number, minReserveUsd: number, maxReserveUsd: number) {
  const seen = new Set<string>();
  const picked: TrackedToken[] = [];
  for (const p of pools) {
    if (picked.length >= count) break;
    if (seen.has(p.mint) || SKIP_MINTS.has(p.mint) || !isMint(p.mint)) continue;
    // The decimals get signed with every price, so a token without them is skipped.
    if (!validDecimals(p.decimals)) continue;
    if (!(p.poolReserveUsd >= minReserveUsd && p.poolReserveUsd <= maxReserveUsd)) continue;
    seen.add(p.mint);
    picked.push({ mint: p.mint, symbol: p.symbol, name: p.name, decimals: p.decimals, imageUrl: p.imageUrl });
  }
  return picked;
}

/**
 * The full list: long-tail tokens from trending pools, plus a few with thin
 * liquidity from new pools (under `floorUsd`), so the page can show the
 * reserve floor refusing a loan on live data.
 */
export function chooseTokens(
  trending: PoolToken[],
  fresh: PoolToken[],
  opts: {
    count: number;
    minReserveUsd: number;
    maxReserveUsd: number;
    thinCount: number;
    thinMinUsd: number;
    floorUsd: number;
  },
): TrackedToken[] {
  const main = pickTokens(trending, opts.count, opts.minReserveUsd, opts.maxReserveUsd);
  const taken = new Set(main.map((t) => t.mint));
  const thinPool = fresh.filter((p) => !taken.has(p.mint) && p.poolReserveUsd < opts.floorUsd);
  const thin = opts.thinCount > 0 ? pickTokens(thinPool, opts.thinCount, opts.thinMinUsd, opts.floorUsd) : [];
  return [...main, ...thin];
}

export function loadTokens(dataDir: string): TrackedToken[] | null {
  try {
    const list = JSON.parse(readFileSync(join(dataDir, "tokens.json"), "utf8"));
    return Array.isArray(list)
      ? (list as TrackedToken[]).filter((t) => isMint(t.mint) && validDecimals(t.decimals))
      : null;
  } catch {
    return null;
  }
}

export function saveTokens(dataDir: string, tokens: TrackedToken[]) {
  mkdirSync(dataDir, { recursive: true });
  const tmp = join(dataDir, "tokens.json.tmp");
  writeFileSync(tmp, JSON.stringify(tokens, null, 2));
  renameSync(tmp, join(dataDir, "tokens.json"));
}
