import { PublicKey } from "@solana/web3.js";

export const TAILFEED_PROGRAM_ID = new PublicKey("9V6CbyFA3p1VDvnQKFqUpVZ24DH3R2vVpxh1iTenE26y");
export const TAILVAULT_PROGRAM_ID = new PublicKey("HsVpEFnPXMgwfWZDsEsgkcjgUD8dWswZ1bMtpbEVF14x");
export const ED25519_PROGRAM_ID = new PublicKey("Ed25519SigVerify111111111111111111111111111");
export const INSTRUCTIONS_SYSVAR_ID = new PublicKey("Sysvar1nstructions1111111111111111111111111");
export const SYSTEM_PROGRAM_ID = new PublicKey("11111111111111111111111111111111");
export const UPGRADEABLE_LOADER_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

export const CONFIG_SEED = new TextEncoder().encode("config");
export const FEED_SEED = new TextEncoder().encode("feed");

/** Must match `QUOTE_TAG` in the program. */
export const QUOTE_TAG = new TextEncoder().encode("TAILFD03");
export const QUOTE_LEN = 118;
/** Time constant of the feed's moving average, as in `constants.rs`. */
export const EMA_TIME_CONSTANT_SECS = 1_800;
/** Most seconds one post counts toward the average, as in `constants.rs`. */
export const EMA_MAX_STEP_SECS = 300;
/** Most decimals a token may have; the program refuses more. */
export const MAX_DECIMALS = 18;
export const BPS = 10_000;

/** Anchor discriminators, from the program IDL. */
export const DISC = {
  initialize: [175, 175, 109, 31, 13, 152, 155, 237],
  setConfig: [108, 158, 154, 175, 212, 98, 52, 66],
  createFeed: [173, 86, 95, 94, 13, 193, 67, 180],
  postUpdate: [133, 95, 207, 175, 11, 79, 118, 44],
  checkBorrow: [188, 195, 209, 127, 51, 68, 59, 12],
  configAccount: [155, 12, 170, 224, 30, 250, 204, 130],
  feedAccount: [69, 191, 16, 227, 132, 187, 84, 227],
} as const;

export function configPda(programId = TAILFEED_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([CONFIG_SEED], programId)[0];
}

/** The upgradeable loader's data account for a program. */
export function programDataPda(programId = TAILFEED_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([programId.toBytes()], UPGRADEABLE_LOADER_ID)[0];
}

export function feedPda(mint: PublicKey, programId = TAILFEED_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([FEED_SEED, mint.toBytes()], programId)[0];
}
