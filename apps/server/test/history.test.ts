import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { History, type PostRecord } from "../src/history.js";

function rec(at: number, observedTs: number, kind: PostRecord["kind"] = "post"): PostRecord {
  return {
    kind,
    observedTs,
    at,
    price: "4127",
    expo: -5,
    bandBps: 45,
    reserveUsdCents: "100000000",
    moveBps: null,
    source: "keeper",
    signature: kind === "post" ? "sig" : null,
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("history", () => {
  it("measures read-to-landed time from posts only", () => {
    const h = new History();
    h.add("m", rec(102, 100));
    h.add("m", rec(105, 100));
    h.add("m", rec(200, 100, "held"));
    h.add("m", rec(301, 300));
    expect(h.landed()).toEqual({ samples: 3, median: 2, p90: 5 });
    expect(h.of("m")).toHaveLength(4);
    expect(h.of("other")).toEqual([]);
  });

  it("keeps the most recent records per token", () => {
    const h = new History();
    for (let i = 0; i < 400; i++) h.add("m", rec(i, i));
    const list = h.of("m");
    expect(list).toHaveLength(360);
    expect(list[0]?.at).toBe(40);
  });

  it("survives a restart and a damaged file", () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-hist-"));
    dirs.push(dir);
    const a = new History(dir);
    a.add("m", rec(10, 8));
    a.saveNow();
    const b = new History(dir);
    expect(b.of("m")).toHaveLength(1);
    expect(b.landed().median).toBe(2);
    writeFileSync(join(dir, "history.json"), "{not json");
    expect(new History(dir).of("m")).toEqual([]);
  });
});
