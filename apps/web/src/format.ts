/**
 * Number formatting for the page. Prices arrive as an integer string and a
 * power of ten, exactly as they sit in the feed account; they stay text
 * until the last step so no digits are lost on the way.
 */

/**
 * A plain decimal string cut to `sig` significant digits, for CoinGecko
 * prices, which arrive with 60 or more decimal places.
 */
export function significantText(text: string, sig = 12): string {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!m) return text;
  const [, sign, int = "", frac = ""] = m;
  const digits = (int + frac).replace(/^0+/, "");
  if (digits.length <= sig) return text.trim();
  const lead = (int + frac).length - digits.length; // zeros before the first significant digit
  const keep = lead + sig;
  const all = (int + frac).slice(0, keep).padEnd(int.length, "0");
  const i = all.slice(0, int.length).replace(/^0+(?=\d)/, "") || "0";
  const f = all.slice(int.length).replace(/0+$/, "");
  return `${sign}${i}${f ? `.${f}` : ""}`;
}

/** `price` times 10^`expo` as a plain decimal string. */
export function decimalText(price: string, expo: number): string {
  const neg = price.startsWith("-");
  const digits = (neg ? price.slice(1) : price).replace(/^0+(?=\d)/, "");
  let out: string;
  if (expo >= 0) out = digits + "0".repeat(expo);
  else {
    const places = -expo;
    const padded = digits.padStart(places + 1, "0");
    const int = padded.slice(0, padded.length - places);
    const frac = padded.slice(padded.length - places).replace(/0+$/, "");
    out = frac ? `${int}.${frac}` : int;
  }
  return neg ? `-${out}` : out;
}

/**
 * A price with `sig` significant digits after any leading zeros, truncated
 * (never rounded up), with thousands separators on the whole part.
 */
export function formatPrice(price: string, expo: number, sig = 4): string {
  const text = decimalText(price, expo);
  const [int = "0", frac = ""] = text.split(".");
  if (int !== "0") {
    const keep = Math.max(2, sig - int.length);
    const f = frac.slice(0, keep).padEnd(Math.min(keep, 2), "0");
    return f ? `${groupDigits(int)}.${f}` : groupDigits(int);
  }
  const lead = frac.search(/[1-9]/);
  if (lead < 0) return "0";
  return `0.${frac.slice(0, lead + sig)}`;
}

/** The price as a float, for drawing only. */
export function priceNumber(price: string, expo: number): number {
  return Number(price) * 10 ** expo;
}

export function groupDigits(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Basis points as a plus-or-minus percentage. */
export function formatBand(bps: number): string {
  const pct = bps / 100;
  const digits = pct >= 10 ? 1 : 2;
  return `±${pct.toFixed(digits)}%`;
}

/** USD cents (as text or bigint) in a short form: $8,412, $868K, $2.31M. */
export function formatUsdCents(cents: string | bigint): string {
  const c = typeof cents === "bigint" ? cents : BigInt(cents || "0");
  const dollars = c / 100n;
  if (dollars < 100_000n) return `$${groupDigits(dollars.toString())}`;
  if (dollars < 1_000_000n) return `$${(dollars / 1000n).toString()}K`;
  if (dollars < 1_000_000_000n) {
    const tenths = (dollars * 100n) / 1_000_000n;
    return `$${(Number(tenths) / 100).toFixed(2)}M`;
  }
  const b = (dollars * 100n) / 1_000_000_000n;
  return `$${(Number(b) / 100).toFixed(2)}B`;
}

/** Whole dollars with separators, from cents. */
export function formatDollars(cents: string | bigint): string {
  const c = typeof cents === "bigint" ? cents : BigInt(cents || "0");
  const d = c / 100n;
  const r = (c % 100n).toString().padStart(2, "0");
  return `$${groupDigits(d.toString())}.${r}`;
}

export function formatAge(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 120) return `${s} s`;
  if (s < 7200) return `${Math.floor(s / 60)} min`;
  if (s < 172_800) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} days`;
}

export function formatUtcTime(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${d.toISOString().slice(11, 19)} UTC`;
}

/**
 * Turns a token amount the visitor typed ("2,000,000" or "12.5") into base
 * units for `decimals`. Returns null for anything that isn't a plain
 * positive number or has more decimals than the token.
 */
export function toBaseUnits(text: string, decimals: number): bigint | null {
  const t = text.replace(/[,\s_]/g, "");
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [int = "0", frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  const units = BigInt(int) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  if (units === 0n || units >= 1n << 64n) return null;
  return units;
}

/** Dollars the visitor typed ("500" or "1,250.50") as cents. */
export function toCents(text: string): bigint | null {
  const t = text.replace(/[,\s_$]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [int = "0", frac = ""] = t.split(".");
  const cents = BigInt(int) * 100n + BigInt(frac.padEnd(2, "0"));
  if (cents === 0n || cents >= 1n << 64n) return null;
  return cents;
}

export function shortKey(key: string): string {
  return key.length > 12 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key;
}
