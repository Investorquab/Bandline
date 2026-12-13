import type { Keypair, PublicKey } from "@solana/web3.js";
import { priceFromDecimal, type Quote, type SignedQuote, signQuote, usdToCents } from "@tailfeed/sdk";
import type { TokenSnapshot } from "./coingecko.js";

export type QuoteResult = { ok: true; signed: SignedQuote } | { ok: false; reason: string };

/** Turns a CoinGecko snapshot into a signed quote, or says why it can't. */
export function quoteFrom(
  snap: TokenSnapshot,
  mint: PublicKey,
  decimals: number,
  programId: PublicKey,
  observedTs: number,
  publisher: Keypair,
  /** Signed risk flags from CoinGecko's token info (see the SDK's `RISK`). */
  riskFlags: number,
): QuoteResult {
  const px = priceFromDecimal(snap.price);
  if (!px) return { ok: false, reason: "CoinGecko gave no usable price" };
  const quote: Quote = {
    programId,
    mint,
    price: px.price,
    expo: px.expo,
    reserveUsdCents: (snap.reserveUsd && usdToCents(snap.reserveUsd)) || 0n,
    volume24hUsdCents: (snap.volume24hUsd && usdToCents(snap.volume24hUsd)) || 0n,
    lastTradeTs: BigInt(snap.lastTradeTs ?? 0),
    observedTs: BigInt(observedTs),
    decimals,
    riskFlags,
  };
  return { ok: true, signed: signQuote(quote, publisher.secretKey) };
}
