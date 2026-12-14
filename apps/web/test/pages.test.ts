// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Responses captured from the local demo (made-up test tokens on a local validator).
const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const feeds = JSON.parse(fixture("feeds.json"));
const history = fixture("history.json");
const stats = fixture("stats.json");
const pull = fixture("pull.json");
const borrowOk = fixture("borrow-ok.json");
const borrowThin = fixture("borrow-thin.json");

const byMint = (symbol: string) => feeds.tokens.find((t: { symbol: string }) => t.symbol === symbol).mint;
const errors: unknown[] = [];
const calls: string[] = [];

function respond(body: string, status = 200) {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

beforeAll(async () => {
  // Ages are measured against the server clock, so freeze the visitor clock to the capture time.
  vi.useFakeTimers({ toFake: ["Date"], now: feeds.now * 1000 });
  window.addEventListener("error", (e) => errors.push(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => errors.push(e.reason));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://localhost");
      switch (url.pathname) {
        case "/api/feeds":
          return respond(JSON.stringify(feeds));
        case "/api/history":
          return url.searchParams.get("mint") === byMint("TESTA")
            ? respond(history)
            : respond(JSON.stringify({ ...JSON.parse(history), mint: url.searchParams.get("mint") }));
        case "/api/stats":
          return respond(stats);
        case "/api/pull":
          return respond(pull);
        case "/api/pull-and-borrow":
          calls.push(url.pathname);
          // Shaped like the server's answer when the post and the vault's check land together.
          return respond(
            JSON.stringify({
              outcome: {
                kind: "posted",
                signature:
                  "5EfCUmbKAeeW6fwfr5LJ2d7EiQj7fQG6ZU8wpPt2XFN9gCRqFvYw5wk9rvnBuMEozBg831WAPQaFmaBrbnYpbHgC",
                moveBps: 0,
                vaultLogs: [],
              },
              feed: feeds.tokens[0].feed,
            }),
          );
        case "/api/check-borrow": {
          const body = JSON.parse(String(init?.body));
          return body.mint === byMint("TESTD") ? respond(borrowThin) : respond(borrowOk);
        }
        default:
          return respond(JSON.stringify({ error: "no such route" }), 404);
      }
    }),
  );
  document.body.innerHTML = '<div id="app"></div>';
  await import("../src/main.js");
  await settle();
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

async function visit(path: string) {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
  return document.getElementById("main")?.textContent ?? "";
}

describe("every page renders from real server responses", () => {
  it("feeds page", async () => {
    const text = await visit("/");
    expect(document.title).toContain("Bandline");
    expect(text).toContain("CoinGecko prices that Solana programs can check");
    expect(text).toContain("Live feeds");
    for (const t of feeds.tokens) expect(text).toContain(t.symbol);
    expect(text).toContain("Thin: under $25K floor");
    expect(text).toContain("Stale: over 120 s");
    expect(text).toMatch(/Moved [\d.]+%, cooling \d+ min/);
    expect(text).toContain("Usable");
    expect(text).toContain("Risk: mint authority");
    expect(document.querySelector(".cluster")?.textContent).toBe("Local validator");
    expect(document.querySelector("svg polyline")).not.toBeNull();
  });

  it("pull and borrow from the feeds page", async () => {
    await visit("/");
    const ask = [...document.querySelectorAll("button")].find((b) => b.textContent === "Ask the vault");
    expect(ask).toBeDefined();
    ask?.click();
    await settle();
    expect(document.querySelector(".verdict.ok")?.textContent).toContain("Allowed by the vault program");
    const sizes = document.querySelector(".size-table");
    expect(sizes?.textContent).toContain("Sells for");
    expect(sizes?.querySelectorAll("tbody tr").length).toBe(4);

    // The allowed check can run for real: a fresh price and the borrow in one transaction.
    const once = [...document.querySelectorAll(".one-tx button")][0] as HTMLButtonElement | undefined;
    expect(once?.textContent).toBe("Run it in one transaction with a fresh price");
    once?.click();
    await settle();
    expect(calls).toContain("/api/pull-and-borrow");
    const steps = document.querySelector(".one-tx .steps")?.textContent ?? "";
    expect(steps).toContain("Bandline Vault's check, in one transaction");
    // The captured responses are from a local validator, which has no Explorer link.
    expect(steps).toContain("Landed in slot");
  });

  it("one feed's page", async () => {
    const text = await visit(`/feed/${byMint("TESTA")}`);
    expect(text).toContain("TESTA");
    expect(text).toContain("Last posts");
    expect(text).toContain("On-chain and CoinGecko now");
    expect(text).toContain("30-minute average");
    expect(text).toContain("Token checks");
  });

  it("borrow page shows a refusal for the thin token", async () => {
    await visit("/borrow");
    const select = document.querySelector("select") as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    if (select) {
      select.value = byMint("TESTD");
      select.dispatchEvent(new Event("change"));
    }
    const ask = [...document.querySelectorAll("button")].find((b) => b.textContent === "Ask the vault");
    ask?.click();
    await settle();
    expect(document.querySelector(".verdict.no")?.textContent).toContain("Refused by the vault program");
  });

  it("builders, how and counts pages", async () => {
    expect(await visit("/builders")).toContain("118 bytes");
    expect(await visit("/how")).toMatch(/guard|Guard/);
    const counts = await visit("/counts");
    expect(counts).toMatch(/\d/);
  });

  it("credits CoinGecko next to its data, with the logo and a link", async () => {
    const api = "https://www.coingecko.com/en/api/?utm_source=bandline&utm_medium=referral";
    for (const path of ["/", `/feed/${byMint("TESTA")}`]) {
      await visit(path);
      const credit = document.querySelector("main .cg-credit");
      expect(credit?.textContent).toContain("Data powered by");
      expect(credit?.querySelector("a")?.getAttribute("href")).toBe(api);
      expect(credit?.querySelector("img")?.getAttribute("src")).toBe("/coingecko-api.svg");
      expect(credit?.querySelector("img")?.getAttribute("alt")).toBe("CoinGecko API");
    }
    const foot = document.querySelector("footer .attribution");
    expect(foot?.textContent).toBe("Powered by CoinGecko API");
    expect(foot?.querySelector("a")?.getAttribute("href")).toBe(api);
  });

  it("a token image that fails to load becomes a blank circle", async () => {
    const { tokenCell } = await import("../src/components.js");
    const row = { ...feeds.tokens[0], imageUrl: "https://assets.geckoterminal.com/abc" };
    const cell = tokenCell(row);
    const img = cell.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://assets.geckoterminal.com/abc");
    img?.dispatchEvent(new Event("error"));
    expect(cell.querySelector("img")).toBeNull();
    expect(cell.querySelector(".token-blank")).not.toBeNull();
  });

  it("unknown paths and bad mints get the not-found page", async () => {
    expect(await visit("/nope")).toContain("There's no page here");
    expect(await visit("/feed/not-a-mint!")).toContain("There's no page here");
  });

  it("token names are never treated as markup", async () => {
    await visit("/");
    expect(document.querySelectorAll("main script, main img[onerror]").length).toBe(0);
  });

  it("raised no errors", () => {
    expect(errors).toEqual([]);
  });
});
