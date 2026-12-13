import { type PublicKey, TransactionInstruction } from "@solana/web3.js";
import { encodeGuards, type GuardSettings } from "./accounts.js";
import {
  configPda,
  DISC,
  feedPda,
  INSTRUCTIONS_SYSVAR_ID,
  programDataPda,
  SYSTEM_PROGRAM_ID,
  TAILFEED_PROGRAM_ID,
  TAILVAULT_PROGRAM_ID,
} from "./constants.js";

function data(disc: readonly number[], ...parts: Uint8Array[]): Buffer {
  return Buffer.concat([Buffer.from(disc), ...parts.map((p) => Buffer.from(p))]);
}

function u64(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

/** `admin` must be the program's upgrade authority. */
export function initializeIx(
  admin: PublicKey,
  publisher: PublicKey,
  guards: GuardSettings,
  programId = TAILFEED_PROGRAM_ID,
) {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: configPda(programId), isSigner: false, isWritable: true },
      { pubkey: programId, isSigner: false, isWritable: false },
      { pubkey: programDataPda(programId), isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: data(DISC.initialize, publisher.toBytes(), encodeGuards(guards)),
  });
}

/** Admin only: sets the admin, the publisher and the guards in one go. */
export function setConfigIx(
  admin: PublicKey,
  newAdmin: PublicKey,
  publisher: PublicKey,
  guards: GuardSettings,
  programId = TAILFEED_PROGRAM_ID,
) {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: false },
      { pubkey: configPda(programId), isSigner: false, isWritable: true },
    ],
    data: data(DISC.setConfig, newAdmin.toBytes(), publisher.toBytes(), encodeGuards(guards)),
  });
}

export function createFeedIx(payer: PublicKey, mint: PublicKey, programId = TAILFEED_PROGRAM_ID) {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: feedPda(mint, programId), isSigner: false, isWritable: true },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: data(DISC.createFeed, mint.toBytes()),
  });
}

/** Must come directly after the Ed25519 check for the quote. */
export function postUpdateIx(mint: PublicKey, programId = TAILFEED_PROGRAM_ID) {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: configPda(programId), isSigner: false, isWritable: false },
      { pubkey: feedPda(mint, programId), isSigner: false, isWritable: true },
      { pubkey: INSTRUCTIONS_SYSVAR_ID, isSigner: false, isWritable: false },
    ],
    data: data(DISC.postUpdate),
  });
}

export function checkBorrowIx(
  mint: PublicKey,
  collateralAmount: bigint,
  borrowUsdCents: bigint,
  feedProgramId = TAILFEED_PROGRAM_ID,
  vaultProgramId = TAILVAULT_PROGRAM_ID,
) {
  return new TransactionInstruction({
    programId: vaultProgramId,
    keys: [{ pubkey: feedPda(mint, feedProgramId), isSigner: false, isWritable: false }],
    data: data(DISC.checkBorrow, u64(collateralAmount), u64(borrowUsdCents)),
  });
}
