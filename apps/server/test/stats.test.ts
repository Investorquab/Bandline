import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Stats } from "../src/state.js";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "stats-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("counts across restarts", () => {
  it("keeps the counts and the first start time", () => {
    const dir = tempDir();
    const a = new Stats();
    a.startedAt = 1_797_240_825;
    a.keeperPosts = 2_426;
    a.pullPosts = 3;
    a.coinGeckoCalls = 207;
    a.bump(a.heldBack, "PriceJumped");
    a.bump(a.refused, "QuoteTooOld");
    a.borrowChecks.allowed = 2;
    a.bump(a.borrowRefusals, "ThinLiquidity");
    a.saveTo(dir);

    const b = new Stats();
    b.restoreFrom(dir);
    expect(b.startedAt).toBe(1_797_240_825);
    expect(b.keeperPosts).toBe(2_426);
    expect(b.pullPosts).toBe(3);
    expect(b.coinGeckoCalls).toBe(207);
    expect(b.heldBack).toEqual({ PriceJumped: 1 });
    expect(b.refused).toEqual({ QuoteTooOld: 1 });
    expect(b.borrowChecks).toEqual({ allowed: 2, refused: 0 });
    expect(b.borrowRefusals).toEqual({ ThinLiquidity: 1 });
  });

  it("starts from zero when there is no file or it is broken", () => {
    const dir = tempDir();
    const fresh = new Stats();
    fresh.restoreFrom(dir);
    expect(fresh.keeperPosts).toBe(0);

    writeFileSync(join(dir, "stats.json"), "{ not json");
    const broken = new Stats();
    broken.restoreFrom(dir);
    expect(broken.keeperPosts).toBe(0);

    writeFileSync(join(dir, "stats.json"), JSON.stringify({ keeperPosts: -5, refused: { X: "a" } }));
    const odd = new Stats();
    odd.restoreFrom(dir);
    expect(odd.keeperPosts).toBe(0);
    expect(odd.refused).toEqual({});
  });
});
