import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { TAILFEED_PROGRAM_ID } from "./constants.js";
import { ed25519Instruction } from "./ed25519.js";
import { postUpdateIx } from "./instructions.js";
import { encodeQuote, type Quote } from "./quote.js";

/** A quote with its signature, as the server hands it out. */
export interface SignedQuote {
  quote: Quote;
  message: Uint8Array;
  signature: Uint8Array;
  publisher: Uint8Array;
}

/** `secretKey` is a 64-byte Ed25519 secret key (seed plus public key). */
export function signQuote(quote: Quote, secretKey: Uint8Array): SignedQuote {
  const message = encodeQuote(quote);
  const signature = nacl.sign.detached(message, secretKey);
  return { quote, message, signature, publisher: secretKey.slice(32) };
}

export function verifySignedQuote(s: SignedQuote): boolean {
  return nacl.sign.detached.verify(s.message, s.signature, s.publisher);
}

/** The two instructions that post a quote. Put them in this order, in one transaction. */
export function postInstructions(s: SignedQuote, programId = TAILFEED_PROGRAM_ID): TransactionInstruction[] {
  const mint: PublicKey = s.quote.mint;
  return [ed25519Instruction(s.publisher, s.signature, s.message), postUpdateIx(mint, programId)];
}
