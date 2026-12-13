import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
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
    if (!(p.poolReserveUsd >= minReserveUsd && p.poolReserveUsd <= maxReserveUsd)) continue;
    seen.add(p.mint);
    picked.push({ mint: p.mint, symbol: p.symbol, name: p.name, decimals: p.decimals, imageUrl: p.imageUrl });
  }
  return picked;
}

export function loadTokens(dataDir: string): TrackedToken[] | null {
  try {
    const list = JSON.parse(readFileSync(join(dataDir, "tokens.json"), "utf8"));
    return Array.isArray(list) ? (list as TrackedToken[]).filter((t) => isMint(t.mint)) : null;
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
