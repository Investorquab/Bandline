import { TransactionInstruction } from "@solana/web3.js";
import { ED25519_PROGRAM_ID } from "./constants.js";

/** Offsets used for a single signature whose data sits inside the check. */
export const PUBKEY_OFFSET = 16;
export const SIGNATURE_OFFSET = 48;
export const MESSAGE_OFFSET = 112;
/** "This instruction": the only index the program accepts. */
export const THIS_INSTRUCTION = 0xffff;

export function ed25519Data(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Uint8Array {
  if (publicKey.length !== 32) throw new Error("public key must be 32 bytes");
  if (signature.length !== 64) throw new Error("signature must be 64 bytes");
  if (message.length > 0xffff) throw new Error("message too long");
  const out = new Uint8Array(MESSAGE_OFFSET + message.length);
  const v = new DataView(out.buffer);
  out[0] = 1; // one signature
  out[1] = 0; // padding
  const entries = [
    SIGNATURE_OFFSET,
    THIS_INSTRUCTION,
    PUBKEY_OFFSET,
    THIS_INSTRUCTION,
    MESSAGE_OFFSET,
    message.length,
    THIS_INSTRUCTION,
  ];
  for (const [i, n] of entries.entries()) v.setUint16(2 + i * 2, n, true);
  out.set(publicKey, PUBKEY_OFFSET);
  out.set(signature, SIGNATURE_OFFSET);
  out.set(message, MESSAGE_OFFSET);
  return out;
}

export function ed25519Instruction(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ED25519_PROGRAM_ID,
    keys: [],
    data: Buffer.from(ed25519Data(publicKey, signature, message)),
  });
}
