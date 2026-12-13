import { PublicKey } from "@solana/web3.js";
import { QUOTE_LEN, QUOTE_TAG } from "./constants.js";

/** What the publisher signs. Field order and widths match `message.rs`. */
export interface Quote {
  programId: PublicKey;
  mint: PublicKey;
  /** Price mantissa: USD price = price * 10^expo. */
  price: bigint;
  expo: number;
  reserveUsdCents: bigint;
  volume24hUsdCents: bigint;
  /** Unix seconds of the pool's last trade, as CoinGecko reports it. */
  lastTradeTs: bigint;
  /** Unix seconds when CoinGecko was read. */
  observedTs: bigint;
  /** Token decimals, signed with the price. */
  decimals: number;
  /** What CoinGecko reports about the token's authorities and sellability (see `risk.ts`). */
  riskFlags: number;
}

export function encodeQuote(q: Quote): Uint8Array {
  const out = new Uint8Array(QUOTE_LEN);
  const v = new DataView(out.buffer);
  out.set(QUOTE_TAG, 0);
  out.set(q.programId.toBytes(), 8);
  out.set(q.mint.toBytes(), 40);
  v.setBigUint64(72, q.price, true);
  v.setInt32(80, q.expo, true);
  v.setBigUint64(84, q.reserveUsdCents, true);
  v.setBigUint64(92, q.volume24hUsdCents, true);
  v.setBigInt64(100, q.lastTradeTs, true);
  v.setBigInt64(108, q.observedTs, true);
  if (!Number.isInteger(q.decimals) || q.decimals < 0 || q.decimals > 255) throw new Error("bad decimals");
  out[116] = q.decimals;
  if (!Number.isInteger(q.riskFlags) || q.riskFlags < 0 || q.riskFlags > 255)
    throw new Error("bad risk flags");
  out[117] = q.riskFlags;
  return out;
}

export function decodeQuote(bytes: Uint8Array): Quote | null {
  if (bytes.length !== QUOTE_LEN) return null;
  for (let i = 0; i < QUOTE_TAG.length; i++) if (bytes[i] !== QUOTE_TAG[i]) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    programId: new PublicKey(bytes.slice(8, 40)),
    mint: new PublicKey(bytes.slice(40, 72)),
    price: v.getBigUint64(72, true),
    expo: v.getInt32(80, true),
    reserveUsdCents: v.getBigUint64(84, true),
    volume24hUsdCents: v.getBigUint64(92, true),
    lastTradeTs: v.getBigInt64(100, true),
    observedTs: v.getBigInt64(108, true),
    decimals: bytes[116] ?? 0,
    riskFlags: bytes[117] ?? 0,
  };
}
