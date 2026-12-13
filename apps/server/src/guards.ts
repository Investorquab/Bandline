import type { GuardSettings } from "@tailfeed/sdk";

/** Settings the init script writes on-chain. The admin can change them later. */
export const DEFAULT_GUARDS: GuardSettings = {
  maxQuoteAgeSecs: 60,
  maxMoveBps: 3_000,
  moveCooldownSecs: 300,
  bandBaseBps: 25,
  bandRefTradeUsd: 1_000,
};
