import { describe, expect, it } from "vitest";
import type { PostRecord } from "../src/api.js";
import { layoutChart } from "../src/chart.js";
import { exitValueCents, vaultFigures } from "../src/guard.js";

const rec = (at: number, price: string, kind: PostRecord["kind"] = "post"): PostRecord => ({
  kind,
  observedTs: at - 1,
  at,
  price,
  expo: -5,
  bandBps: 100,
  reserveUsdCents: "100000000",
  moveBps: kind === "held" ? 4100 : null,
  source: "keeper",
  signature: kind === "post" ? "sig" : null,
});

describe("strip chart layout", () => {
  const opts = { width: 600, height: 220, windowSecs: 600, maxAgeSecs: 120 };

  it("places posts by time and keeps the band inside the plot", () => {
    const now = 10_000;
    const L = layoutChart(
      [rec(9_000, "4000"), rec(9_500, "4000"), rec(9_800, "4100"), rec(9_900, "4050")],
      now,
      opts,
    );
    expect(L.posts).toHaveLength(3); // the first is outside the window
    expect(L.posts[0]?.x).toBeCloseTo(100);
    expect(L.posts[2]?.x).toBeCloseTo(500);
    for (const p of L.posts) {
      expect(p.highY).toBeGreaterThanOrEqual(0);
      expect(p.lowY).toBeLessThanOrEqual(L.plotHeight);
      expect(p.highY).toBeLessThan(p.y);
      expect(p.lowY).toBeGreaterThan(p.y);
    }
    // Higher price sits higher on the chart.
    expect(L.posts[1]?.y).toBeLessThan(L.posts[0]?.y ?? 0);
    expect(L.ageLimitX).toBeCloseTo(480);
  });

  it("separates held-back moves and copes with one flat point", () => {
    const L = layoutChart([rec(9_990, "4000"), rec(9_995, "5600", "held")], 10_000, opts);
    expect(L.posts).toHaveLength(1);
    expect(L.held).toHaveLength(1);
    expect(Number.isFinite(L.posts[0]?.y)).toBe(true);
  });

  it("draws nothing when there are no posts", () => {
    const L = layoutChart([], 10_000, opts);
    expect(L.posts).toEqual([]);
  });
});

describe("exit value", () => {
  it("matches the vault's numbers", () => {
    expect(exitValueCents(410_842n, 100_000_000n)).toBe(407_493n);
    expect(exitValueCents(41_084_285n, 100_000_000n)).toBe(22_552_894n);
    expect(exitValueCents(5n, 0n)).toBe(0n);
  });
});

describe("vault log", () => {
  it("reads the value, the exit value and the limit", () => {
    expect(
      vaultFigures([
        "tailvault: collateral 410842 cents at the cautious price, 407493 cents if sold into the pool, limit 162997 cents, asked 50000",
      ]),
    ).toEqual({ quotedCents: 410842n, exitCents: 407493n, limitCents: 162997n });
    expect(vaultFigures(["tailvault: refused, ThinLiquidity"])).toBeNull();
  });
});
