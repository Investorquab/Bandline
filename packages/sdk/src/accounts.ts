import { PublicKey } from "@solana/web3.js";
import { DISC } from "./constants.js";

export interface Feed {
  mint: PublicKey;
  price: bigint;
  expo: number;
  bandBps: number;
  reserveUsdCents: bigint;
  volume24hUsdCents: bigint;
  lastTradeTs: bigint;
  observedTs: bigint;
  postedTs: bigint;
  postedSlot: bigint;
  updates: bigint;
  decimals: number;
  /** Signed risk flags from the last post (see `risk.ts`). */
  riskFlags: number;
  /** 30-minute moving average of the price, at 18 decimals. */
  emaE18: bigint;
  bump: number;
}

export interface GuardSettings {
  maxQuoteAgeSecs: number;
  maxMoveBps: number;
  moveCooldownSecs: number;
  bandBaseBps: number;
  bandRefTradeUsd: number;
}

export interface Config extends GuardSettings {
  admin: PublicKey;
  publisher: PublicKey;
  bump: number;
}

export const FEED_SIZE = 8 + 32 + 8 + 4 + 4 + 7 * 8 + 1 + 1 + 16 + 1;
export const CONFIG_SIZE = 8 + 32 + 32 + 4 * 5 + 1;

function checkDisc(data: Uint8Array, disc: readonly number[], name: string) {
  for (let i = 0; i < 8; i++) {
    if (data[i] !== disc[i]) throw new Error(`not a Tailfeed ${name} account`);
  }
}

export function decodeFeed(data: Uint8Array): Feed {
  if (data.length < FEED_SIZE) throw new Error("feed account too short");
  checkDisc(data, DISC.feedAccount, "Feed");
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8;
  const mint = new PublicKey(data.slice(o, o + 32));
  o += 32;
  const u64 = () => {
    const x = v.getBigUint64(o, true);
    o += 8;
    return x;
  };
  const i64 = () => {
    const x = v.getBigInt64(o, true);
    o += 8;
    return x;
  };
  const price = u64();
  const expo = v.getInt32(o, true);
  o += 4;
  const bandBps = v.getUint32(o, true);
  o += 4;
  return {
    mint,
    price,
    expo,
    bandBps,
    reserveUsdCents: u64(),
    volume24hUsdCents: u64(),
    lastTradeTs: i64(),
    observedTs: i64(),
    postedTs: i64(),
    postedSlot: u64(),
    updates: u64(),
    decimals: data[o] ?? 0,
    riskFlags: data[o + 1] ?? 0,
    emaE18: v.getBigUint64(o + 2, true) | (v.getBigUint64(o + 10, true) << 64n),
    bump: data[o + 18] ?? 0,
  };
}

export function decodeConfig(data: Uint8Array): Config {
  if (data.length < CONFIG_SIZE) throw new Error("config account too short");
  checkDisc(data, DISC.configAccount, "Config");
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    admin: new PublicKey(data.slice(8, 40)),
    publisher: new PublicKey(data.slice(40, 72)),
    maxQuoteAgeSecs: v.getUint32(72, true),
    maxMoveBps: v.getUint32(76, true),
    moveCooldownSecs: v.getUint32(80, true),
    bandBaseBps: v.getUint32(84, true),
    bandRefTradeUsd: v.getUint32(88, true),
    bump: data[92] ?? 0,
  };
}

export function encodeGuards(g: GuardSettings): Uint8Array {
  const out = new Uint8Array(20);
  const v = new DataView(out.buffer);
  const fields = [g.maxQuoteAgeSecs, g.maxMoveBps, g.moveCooldownSecs, g.bandBaseBps, g.bandRefTradeUsd];
  for (const [i, n] of fields.entries()) v.setUint32(i * 4, n, true);
  return out;
}
