/**
 * Risk flags signed with each quote, as in `risk.rs`. The low bits say what
 * CoinGecko reported; the high bits say it could not tell. Readers choose
 * which reported flags to refuse; unknown answers are kept but refuse nothing
 * by themselves.
 */
export const RISK = {
  MINT_AUTHORITY: 1 << 0,
  FREEZE_AUTHORITY: 1 << 1,
  HONEYPOT: 1 << 2,
  MINT_AUTHORITY_UNKNOWN: 1 << 4,
  FREEZE_AUTHORITY_UNKNOWN: 1 << 5,
  HONEYPOT_UNKNOWN: 1 << 6,
} as const;

export const RISK_ALL =
  RISK.MINT_AUTHORITY |
  RISK.FREEZE_AUTHORITY |
  RISK.HONEYPOT |
  RISK.MINT_AUTHORITY_UNKNOWN |
  RISK.FREEZE_AUTHORITY_UNKNOWN |
  RISK.HONEYPOT_UNKNOWN;

/** The flags `post_update` accepts: defined bits only, never reported and unknown at once. */
export function validRiskFlags(flags: number): boolean {
  if (!Number.isInteger(flags) || flags < 0 || flags > 255) return false;
  if ((flags & ~RISK_ALL) !== 0) return false;
  return (flags & (flags >> 4) & 0b111) === 0;
}

/** Plain words for each reported or unknown flag, for pages and the API. */
export function describeRisk(flags: number): { reported: string[]; unknown: string[] } {
  const items: [number, number, string][] = [
    [RISK.MINT_AUTHORITY, RISK.MINT_AUTHORITY_UNKNOWN, "mint authority"],
    [RISK.FREEZE_AUTHORITY, RISK.FREEZE_AUTHORITY_UNKNOWN, "freeze authority"],
    [RISK.HONEYPOT, RISK.HONEYPOT_UNKNOWN, "honeypot"],
  ];
  const reported: string[] = [];
  const unknown: string[] = [];
  for (const [bit, unk, name] of items) {
    if (flags & bit) reported.push(name);
    else if (flags & unk) unknown.push(name);
  }
  return { reported, unknown };
}
