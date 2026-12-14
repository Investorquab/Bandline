import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../src/api.js";
import type { Feeder } from "../src/feeder.js";

// Serving the web build. The feeder is never touched for non-API paths.
describe("web build serving", () => {
  const dir = mkdtempSync(join(tmpdir(), "tailfeed-static-"));
  const dist = join(dir, "dist");
  const server = createApi({
    feeder: {} as Feeder,
    trustProxy: false,
    webDist: dist,
    pullsPerIpPerMin: 5,
    pullsPerMin: 50,
    cluster: "localnet",
  });
  let base = "";

  beforeAll(async () => {
    mkdirSync(join(dist, "assets"), { recursive: true });
    mkdirSync(join(dir, "dist-old"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>t</title>");
    writeFileSync(join(dist, "assets", "app-1.js"), "console.log(1)");
    writeFileSync(join(dir, "dist-old", "secret.txt"), "should not be served");
    writeFileSync(join(dir, "outside.txt"), "should not be served");
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("serves files, hashed assets for a year, and the page for client routes", async () => {
    const asset = await fetch(`${base}/assets/app-1.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    const page = await fetch(`${base}/feed/abc`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-cache");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    // Token images come from CoinGecko and from GeckoTerminal, its onchain image host.
    expect(page.headers.get("content-security-policy")).toContain("https://assets.geckoterminal.com");
    expect(await page.text()).toContain("<title>t</title>");
  });

  it("refuses paths that leave the build folder or are badly encoded", async () => {
    for (const p of ["/..%2foutside.txt", "/..%2fdist-old%2fsecret.txt", "/%E0%A4%A", "/a%00b"]) {
      const res = await fetch(`${base}${p}`);
      expect(res.status, p).toBe(400);
      expect(await res.text()).not.toContain("should not be served");
    }
  });

  it("answers unknown API paths and other methods plainly", async () => {
    expect((await fetch(`${base}/api/nothing`)).status).toBe(404);
    expect((await fetch(`${base}/`, { method: "DELETE" })).status).toBe(405);
  });
});
