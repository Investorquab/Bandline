import { api, explorerAddress, explorerTx, type PostRecord } from "../api.js";
import { borrowPanel, coinGeckoCredit, feedChart, guardBadge, pullPanel, tokenCell } from "../components.js";
import { h, replace } from "../dom.js";
import {
  decimalText,
  formatAge,
  formatBand,
  formatPrice,
  formatUsdCents,
  formatUtcTime,
  groupDigits,
  shortKey,
  significantText,
} from "../format.js";
import { emaGapBps, tokenLabel } from "../guard.js";
import type { Page } from "../main.js";
import { link } from "../router.js";

export const feedPage: Page = (root, store, params) => {
  const mint = params.mint ?? "";
  const head = h("div", { class: "feed-head" });
  const chart = feedChart(store, { width: 760, height: 280, windowSecs: 3 * 3600 });
  const facts = h("div", { class: "facts" });
  const posts = h("div", { class: "posts" });
  const pull = pullPanel(store, mint, { fixed: true });
  const borrow = borrowPanel(store, mint);

  root.append(
    h("p", { class: "crumb" }, link("/", "Feeds"), " / ", h("span", null, shortKey(mint))),
    head,
    chart.el,
    h("section", { class: "block two" }, facts, posts),
    h("section", { class: "panels" }, pull.el, borrow.el),
  );

  let history: PostRecord[] = [];
  const loadPosts = async () => {
    try {
      history = (await api.history(mint)).records;
    } catch {
      // The table below keeps its last state.
    }
    drawPosts();
  };

  const drawPosts = () => {
    const cluster = store.data?.cluster ?? "devnet";
    const recent = [...history].reverse().slice(0, 12);
    replace(
      posts,
      h("h2", null, "Last posts"),
      recent.length === 0
        ? h("p", { class: "muted" }, "No posts recorded since the server started.")
        : h(
            "table",
            { class: "mini num" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", { scope: "col" }, "Time"),
                h("th", { scope: "col", class: "r" }, "Price"),
                h("th", { scope: "col", class: "r" }, "Band"),
                h("th", { scope: "col" }, "What"),
              ),
            ),
            h(
              "tbody",
              null,
              recent.map((r) => {
                const url = r.signature ? explorerTx(r.signature, cluster) : null;
                const what =
                  r.kind === "held"
                    ? `held back, moved ${Math.round((r.moveBps ?? 0) / 100)}%`
                    : r.source === "pull"
                      ? "posted, visitor's pull"
                      : "posted by the keeper";
                return h(
                  "tr",
                  { class: r.kind === "held" ? "held" : null },
                  h("td", null, formatUtcTime(r.at)),
                  h("td", { class: "r" }, formatPrice(r.price, r.expo)),
                  h("td", { class: "r" }, formatBand(r.bandBps)),
                  h("td", null, url ? h("a", { href: url, target: "_blank", rel: "noopener" }, what) : what),
                );
              }),
            ),
          ),
    );
  };

  const draw = () => {
    const data = store.data;
    const row = store.token(mint);
    if (!data) {
      replace(head, h("h1", null, store.error ?? "Loading"));
      return;
    }
    if (!row) {
      replace(
        head,
        h("h1", null, "Tailfeed doesn't track this token"),
        h("p", null, link("/", "See the tracked feeds")),
      );
      return;
    }
    document.title = `${tokenLabel(row)} feed · Tailfeed`;
    replace(head, h("h1", null, tokenCell(row)), guardBadge(row, store));
    const f = row.feed && row.feed.updates !== "0" ? row.feed : null;
    const cg = row.coingecko;
    const accountUrl = explorerAddress(row.feedAddress, data.cluster);
    const factRow = (label: string, onchain: string, now: string) =>
      h(
        "tr",
        null,
        h("th", { scope: "row" }, label),
        h("td", { class: "r" }, onchain),
        h("td", { class: "r" }, now),
      );
    replace(
      facts,
      h("h2", null, "On-chain and CoinGecko now"),
      h(
        "table",
        { class: "mini num" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("td"),
            h("th", { scope: "col", class: "r" }, "Feed account"),
            h("th", { scope: "col", class: "r" }, "CoinGecko, last read"),
          ),
        ),
        h(
          "tbody",
          null,
          factRow(
            "Price (USD)",
            f ? decimalText(f.price, f.expo) : "none",
            cg ? significantText(cg.price) : "not read yet",
          ),
          factRow(
            "Pool reserve",
            f ? formatUsdCents(f.reserveUsdCents) : "",
            cg?.reserveUsd ? `$${groupDigits(cg.reserveUsd.split(".")[0] ?? "0")}` : "",
          ),
          factRow(
            "24 h volume",
            f ? formatUsdCents(f.volume24hUsdCents) : "",
            cg?.volume24hUsd ? `$${groupDigits(cg.volume24hUsd.split(".")[0] ?? "0")}` : "",
          ),
          factRow("Band", f ? formatBand(f.bandBps) : "", ""),
          factRow("30-minute average", f ? emaText(f.emaE18, f.expo) : "", ""),
          factRow("Off its average", f ? gapText(emaGapBps(f)) : "", ""),
          factRow("Token checks", f ? riskText(f.risk) : "", ""),
          factRow(
            "Read from CoinGecko",
            f ? `${formatAge(store.nowSecs() - Number(f.observedTs))} ago` : "",
            cg ? `${formatAge(store.nowSecs() - cg.readAt)} ago` : "",
          ),
          factRow("Updates", f ? groupDigits(f.updates) : "0", ""),
        ),
      ),
      coinGeckoCredit(),
      h(
        "dl",
        { class: "keys" },
        h("dt", null, "Feed account"),
        h(
          "dd",
          null,
          accountUrl
            ? h("a", { href: accountUrl, target: "_blank", rel: "noopener" }, row.feedAddress)
            : row.feedAddress,
        ),
        h("dt", null, "Token mint"),
        h("dd", null, row.mint),
      ),
    );
  };

  chart.show(mint);
  void loadPosts();
  const off = store.subscribe(() => {
    draw();
    chart.draw();
    pull.update();
    borrow.update();
    void loadPosts();
  });
  const tick = window.setInterval(() => chart.tick(), 1000);
  draw();

  return () => {
    off();
    window.clearInterval(tick);
    chart.stop();
  };
};

/** The average, cut to the price's own digits so it reads like the price. */
function emaText(emaE18: string, expo: number): string {
  const e = BigInt(emaE18 || "0");
  if (e === 0n) return "starts at the next post";
  const shift = 18 + expo;
  const scaled = shift >= 0 ? e / 10n ** BigInt(shift) : e * 10n ** BigInt(-shift);
  return decimalText(scaled.toString(), expo);
}

function gapText(bps: number | null): string {
  return bps === null ? "" : `${(bps / 100).toFixed(2)}%`;
}

/** CoinGecko's authority and honeypot checks, as signed with the price. */
function riskText(r: { reported: string[]; unknown: string[] }): string {
  const parts: string[] = [];
  if (r.reported.length) parts.push(`reported: ${r.reported.join(", ")}`);
  if (r.unknown.length) parts.push(`unknown: ${r.unknown.join(", ")}`);
  return parts.length ? parts.join("; ") : "no mint or freeze authority, not a honeypot";
}
