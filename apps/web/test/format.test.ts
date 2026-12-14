import { describe, expect, it } from "vitest";
import {
  decimalText,
  formatAge,
  formatBand,
  formatDollars,
  formatPrice,
  formatUsdCents,
  significantText,
  toBaseUnits,
  toCents,
} from "../src/format.js";

describe("prices", () => {
  it("writes the exact decimal from price and exponent", () => {
    expect(decimalText("4127", -5)).toBe("0.04127");
    expect(decimalText("7380036862", -13)).toBe("0.0007380036862");
    expect(decimalText("1262199917", -9)).toBe("1.262199917");
    expect(decimalText("1500", -3)).toBe("1.5");
    expect(decimalText("12", 2)).toBe("1200");
    expect(decimalText("0", -5)).toBe("0");
  });

  it("shows four significant digits, truncated", () => {
    expect(formatPrice("4127", -5)).toBe("0.04127");
    expect(formatPrice("7380036862", -13)).toBe("0.0007380");
    expect(formatPrice("1262199917", -9)).toBe("1.262");
    expect(formatPrice("12345678", -3)).toBe("12,345.67");
    expect(formatPrice("41999", -5)).toBe("0.4199");
    expect(formatPrice("0", 0)).toBe("0");
  });
});

describe("money and time", () => {
  it("formats bands, reserves and ages", () => {
    expect(formatBand(45)).toBe("±0.45%");
    expect(formatBand(2394)).toBe("±23.9%");
    expect(formatUsdCents("841299")).toBe("$8,412");
    expect(formatUsdCents("86800000")).toBe("$868K");
    expect(formatUsdCents("231000000")).toBe("$2.31M");
    expect(formatUsdCents(125880537n)).toBe("$1.25M");
    expect(formatDollars(164336n)).toBe("$1,643.36");
    expect(formatAge(41)).toBe("41 s");
    expect(formatAge(212)).toBe("3 min");
  });
});

describe("what a visitor types", () => {
  it("turns token amounts into base units", () => {
    expect(toBaseUnits("2,000,000", 6)).toBe(2_000_000_000_000n);
    expect(toBaseUnits("12.5", 9)).toBe(12_500_000_000n);
    expect(toBaseUnits("1.0000001", 6)).toBeNull();
    expect(toBaseUnits("-5", 6)).toBeNull();
    expect(toBaseUnits("0", 6)).toBeNull();
    expect(toBaseUnits("1e9", 6)).toBeNull();
    expect(toBaseUnits("99999999999999999999", 6)).toBeNull();
  });

  it("turns dollars into cents", () => {
    expect(toCents("500")).toBe(50_000n);
    expect(toCents("$1,250.5")).toBe(125_050n);
    expect(toCents("1.234")).toBeNull();
    expect(toCents("abc")).toBeNull();
  });
});

describe("significantText", () => {
  it("cuts CoinGecko's long decimals to 12 significant digits", () => {
    expect(significantText("0.079553207174990755701594170968639115227612")).toBe("0.0795532071749");
    expect(significantText("0.0000002124193844221765437781")).toBe("0.000000212419384422");
    expect(significantText("1234567.891234567891")).toBe("1234567.89123");
    expect(significantText("123456789012345")).toBe("123456789012000");
  });
  it("leaves short and odd values alone", () => {
    expect(significantText("0.0794")).toBe("0.0794");
    expect(significantText("0")).toBe("0");
    expect(significantText("not a number")).toBe("not a number");
  });
});
