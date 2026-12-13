import { ApiError, api, type StatsResponse } from "../api.js";
import { h, replace } from "../dom.js";
import { formatAge, formatUtcTime, groupDigits } from "../format.js";
import type { Page } from "../main.js";

const NAMES: Record<string, string> = {
  PriceJumped: "price jumped inside the cooldown",
  QuoteTooOld: "quote too old",
  QuoteNotNewer: "quote not newer",
  QuoteFromFuture: "quote from the future",
  UnknownPublisher: "unknown publisher",
  BadQuote: "bad quote",
  BadPrice: "bad price",
  MissingSignatureCheck: "no signature check",
  BadSignatureLayout: "bad signature check",
  FeedNeverPosted: "never posted",
  FeedStale: "stale price",
  ThinLiquidity: "thin liquidity",
  BandTooWide: "band too wide",
  BorrowTooLarge: "loan too large",
  MathOverflow: "amounts too large",
  expired: "transaction expired",
  Unknown: "other",
};

function n(v: number): string {
  return groupDigits(String(v));
}

function breakdown(title: string, map: Record<string, number>): HTMLElement {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  return h(
    "div",
    { class: "breakdown" },
    h("h3", null, title),
    entries.length === 0
      ? h("p", { class: "muted" }, "None so far.")
      : h(
          "ul",
          null,
          entries.map(([k, v]) => h("li", null, h("span", { class: "num" }, n(v)), ` ${NAMES[k] ?? k}`)),
        ),
  );
}

export const countsPage: Page = (root) => {
  const body = h("div", { class: "counts" }, h("p", { class: "muted" }, "Loading counts"));
  const since = h("p", { class: "lede" });
  root.append(h("section", { class: "plain" }, h("h1", null, "Counts"), since), body);

  const draw = (s: StatsResponse) => {
    since.textContent = `Since the server started at ${formatUtcTime(s.startedAt)} (${formatAge(s.now - s.startedAt)} ago). Counts reset when it restarts.`;
    const tile = (label: string, value: string, note?: string) =>
      h(
        "div",
        { class: "tile" },
        h("span", { class: "tile-value num" }, value),
        h("span", { class: "tile-label" }, label),
        note ? h("span", { class: "tile-note" }, note) : null,
      );
    const l = s.landedSecs;
    replace(
      body,
      h(
        "div",
        { class: "tiles" },
        tile("posts by the keeper", n(s.keeperPosts)),
        tile("posts from visitors' pulls", n(s.pullPosts)),
        tile("tokens tracked", n(s.tracked), `${n(s.feedsCreated)} feed accounts created`),
        tile(
          "seconds from CoinGecko read to landed, median",
          l.median === null ? "none yet" : String(l.median),
          l.p90 === null ? undefined : `90% within ${l.p90} s, ${n(l.samples)} posts`,
        ),
        tile("CoinGecko API calls", n(s.coinGeckoCalls), `${n(s.coinGeckoErrors)} failed`),
        tile(
          "borrow checks",
          n(s.borrowChecks.allowed + s.borrowChecks.refused),
          `${n(s.borrowChecks.allowed)} allowed, ${n(s.borrowChecks.refused)} refused`,
        ),
      ),
      h(
        "div",
        { class: "breakdowns" },
        breakdown("Moves held back by the keeper", s.heldBack),
        breakdown("Posts the program refused", s.refused),
        breakdown("Loans the vault refused", s.borrowRefusals),
      ),
    );
  };

  const load = async () => {
    try {
      draw(await api.stats());
    } catch (e) {
      replace(
        body,
        h("p", { class: "note-red" }, e instanceof ApiError ? e.message : "Counts couldn't be loaded."),
      );
    }
  };
  void load();
  const t = window.setInterval(() => void load(), 10_000);
  return () => window.clearInterval(t);
};
