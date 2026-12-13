/**
 * CoinGecko returns prices and reserves as decimal strings, sometimes with a
 * hundred or more digits after the point. These helpers turn them into
 * integers without going through floating point.
 */

const U64_MAX = (1n << 64n) - 1n;

interface Parsed {
  digits: string; // no leading zeros, may be ""
  /** value = digits * 10^exp10 */
  exp10: number;
}

function parse(text: string): Parsed | null {
  const s = text.trim();
  const m = /^\+?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return null;
  const int = m[1] ?? "";
  const frac = m[2] ?? "";
  const e = m[3] ? Number.parseInt(m[3], 10) : 0;
  const digits = (int + frac).replace(/^0+/, "");
  return { digits, exp10: e - frac.length };
}

/**
 * Converts a USD price string to a mantissa and exponent with at most
 * `sigDigits` significant digits (truncated, never rounded up).
 * Returns null for zero, negative or unreadable input, or if the exponent
 * would leave the range the program accepts (-30..0).
 */
export function priceFromDecimal(text: string, sigDigits = 12): { price: bigint; expo: number } | null {
  const p = parse(text);
  if (!p || p.digits === "") return null;
  let { digits, exp10 } = p;
  if (digits.length > sigDigits) {
    exp10 += digits.length - sigDigits;
    digits = digits.slice(0, sigDigits);
  }
  // Prefer a non-positive exponent: move positive powers into the mantissa.
  while (exp10 > 0) {
    digits += "0";
    exp10 -= 1;
  }
  // Drop trailing zeros while the exponent stays <= 0.
  while (digits.length > 1 && digits.endsWith("0") && exp10 < 0) {
    digits = digits.slice(0, -1);
    exp10 += 1;
  }
  if (exp10 < -30) return null;
  const price = BigInt(digits);
  if (price === 0n || price > U64_MAX) return null;
  return { price, expo: exp10 };
}

/** USD amount string to whole cents, truncated. Null if unreadable or too large. */
export function usdToCents(text: string): bigint | null {
  const p = parse(text);
  if (!p) return null;
  if (p.digits === "") return 0n;
  const shift = p.exp10 + 2;
  let cents: bigint;
  if (shift >= 0) {
    cents = BigInt(p.digits) * 10n ** BigInt(shift);
  } else {
    const keep = p.digits.length + shift;
    cents = keep <= 0 ? 0n : BigInt(p.digits.slice(0, keep));
  }
  return cents > U64_MAX ? null : cents;
}
