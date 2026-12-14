import { ApiError, api, explorerTx, type PostRecord, type TokenRow } from "./api.js";
import { renderChart } from "./chart.js";
import { type Child, h, replace } from "./dom.js";
import {
  formatAge,
  formatBand,
  formatDollars,
  formatPrice,
  formatUsdCents,
  formatUtcTime,
  groupDigits,
  toBaseUnits,
  toCents,
} from "./format.js";
import { exitValueCents, guardState, refusalSentence, tokenLabel, vaultFigures } from "./guard.js";
import { link } from "./router.js";
import type { FeedStore } from "./store.js";

/** CoinGecko's attribution guide: the official logo, linked, next to the data it credits. */
export const COINGECKO_API_URL = "https://www.coingecko.com/en/api/?utm_source=bandline&utm_medium=referral";

export function coinGeckoCredit(): HTMLElement {
  return h(
    "p",
    { class: "cg-credit" },
    h("span", null, "Data powered by"),
    h(
      "a",
      {
        href: COINGECKO_API_URL,
        target: "_blank",
        rel: "noopener",
        "aria-label": "Powered by CoinGecko API",
      },
      h("img", { src: "/coingecko-api.svg", alt: "CoinGecko API", width: 132, height: 24 }),
    ),
  );
}

export function tokenCell(row: TokenRow, withName = true): HTMLElement {
  return h(
    "span",
    { class: "token" },
    row.imageUrl?.startsWith("https://")
      ? h("img", {
          src: row.imageUrl,
          alt: "",
          width: 20,
          height: 20,
          loading: "lazy",
          referrerpolicy: "no-referrer",
          // An image that fails to load shows the same blank circle as a token without one.
          onerror: (e: Event) =>
            (e.target as HTMLElement).replaceWith(h("span", { class: "token-blank", "aria-hidden": "true" })),
        })
      : h("span", { class: "token-blank", "aria-hidden": "true" }),
    h("span", { class: "token-symbol" }, tokenLabel(row)),
    withName && row.name && row.name !== row.symbol ? h("span", { class: "token-name" }, row.name) : null,
  );
}

export function guardBadge(row: TokenRow, store: FeedStore): HTMLElement {
  const data = store.data;
  if (!data) return h("span");
  const g = guardState(row, store.nowSecs(), data.vaultPolicy);
  return h(
    "span",
    { class: `guard guard-${g.kind}` },
    h("span", { class: "guard-mark", "aria-hidden": "true" }),
    g.label,
  );
}

function ageOf(row: TokenRow, store: FeedStore): number | null {
  return row.feed && row.feed.updates !== "0" ? store.nowSecs() - Number(row.feed.observedTs) : null;
}

/** The live table on the front page and the feed list. */
export function feedsTable(store: FeedStore): { el: HTMLElement; update: () => void; tick: () => void } {
  const body = h("tbody");
  const el = h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "feeds num" },
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", { scope: "col" }, "Token"),
          h("th", { scope: "col", class: "r" }, "Price (USD)"),
          h("th", { scope: "col", class: "r" }, "Band"),
          h("th", { scope: "col", class: "r" }, "Reserve"),
          h("th", { scope: "col", class: "r" }, "Age"),
          h("th", { scope: "col" }, "Guard"),
        ),
      ),
      body,
    ),
  );
  let cells = new Map<string, { age: HTMLElement; guard: HTMLElement }>();
  let key = "";
  const tick = () => {
    for (const [mint, c] of cells) {
      const row = store.token(mint);
      if (!row) continue;
      const age = ageOf(row, store);
      c.age.textContent = age !== null ? formatAge(age) : "";
      replace(c.guard, guardBadge(row, store));
    }
  };
  const update = () => {
    const data = store.data;
    if (!data) {
      cells = new Map();
      key = "";
      replace(body, h("tr", null, h("td", { colspan: 6, class: "empty" }, store.error ?? "Loading feeds")));
      return;
    }
    if (data.tokens.length === 0) {
      cells = new Map();
      key = "";
      replace(body, h("tr", null, h("td", { colspan: 6, class: "empty" }, "No tokens are tracked yet.")));
      return;
    }
    // Rebuild only when a value changed, so focus and hover survive a refresh.
    const next = JSON.stringify(
      data.tokens.map((t) => [t.mint, t.feed?.updates, t.feed?.price, t.status.coolingUntil]),
    );
    if (next === key) return tick();
    key = next;
    cells = new Map();
    replace(
      body,
      data.tokens.map((row) => {
        const f = row.feed && row.feed.updates !== "0" ? row.feed : null;
        const ageCell = h("td", { class: "r" });
        const guardCell = h("td");
        cells.set(row.mint, { age: ageCell, guard: guardCell });
        return h(
          "tr",
          null,
          h("td", null, link(`/feed/${row.mint}`, tokenCell(row), "token-link")),
          h("td", { class: "r" }, f ? formatPrice(f.price, f.expo) : "none"),
          h("td", { class: "r" }, f ? formatBand(f.bandBps) : ""),
          h("td", { class: "r" }, f ? formatUsdCents(f.reserveUsdCents) : ""),
          ageCell,
          guardCell,
        );
      }),
    );
    tick();
  };
  update();
  return { el, update, tick };
}

/** A token picker shared by the pull and borrow panels. */
function tokenSelect(store: FeedStore, selected: string | null, id: string): HTMLSelectElement {
  const sel = h("select", { id });
  let key = "";
  const fill = () => {
    const tokens = store.data?.tokens ?? [];
    const next = tokens.map((t) => t.mint).join(",");
    if (next === key) return;
    key = next;
    const keep = sel.value || selected;
    replace(
      sel,
      (store.data?.tokens ?? []).map((t) =>
        h(
          "option",
          { value: t.mint, selected: t.mint === keep },
          `${tokenLabel(t)}${t.name && t.name !== t.symbol ? `, ${t.name}` : ""}`,
        ),
      ),
    );
  };
  fill();
  return Object.assign(sel, { refill: fill });
}

function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429 && e.retryAfterSecs) return `${e.message}. Try again in ${e.retryAfterSecs} s.`;
    return e.message;
  }
  return "Something went wrong. Try again.";
}

/** "Pull a fresh price": a visitor asks for a CoinGecko read posted now. */
export function pullPanel(store: FeedStore, initial: string | null, opts: { fixed?: boolean } = {}) {
  const sel = tokenSelect(store, initial, "pull-token");
  const button = h("button", { class: "btn primary", type: "submit" }, "Pull a fresh price");
  const result = h("div", { class: "panel-result", "aria-live": "polite" });
  const title = h("h2", null, "Pull a fresh price");
  const setTitle = () => {
    const row = store.token(sel.value);
    title.textContent = row ? `Pull a fresh ${tokenLabel(row)} price` : "Pull a fresh price";
  };
  sel.addEventListener("change", setTitle);
  setTitle();

  const form = h(
    "form",
    { class: "panel-form" },
    opts.fixed ? null : h("label", { for: "pull-token" }, "Token"),
    opts.fixed ? null : sel,
    button,
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const mint = sel.value;
    if (!mint) return;
    button.disabled = true;
    button.textContent = "Reading CoinGecko and posting";
    replace(
      result,
      h("p", { class: "muted" }, "Reading CoinGecko's onchain price and sending one transaction."),
    );
    try {
      const r = await api.pull(mint);
      const cluster = store.data?.cluster ?? "devnet";
      const o = r.outcome;
      if (o.kind === "posted") {
        const f = r.feed;
        const url = explorerTx(o.signature, cluster);
        replace(
          result,
          h(
            "ol",
            { class: "steps num" },
            h(
              "li",
              null,
              `CoinGecko onchain price read and signed, ${f ? formatUtcTime(Number(f.observedTs)) : "just now"}`,
            ),
            h("li", null, "Ed25519 check and Bandline post in one transaction"),
            h(
              "li",
              null,
              `Landed in slot ${f ? groupDigits(f.postedSlot) : "?"}`,
              url
                ? [" · ", h("a", { href: url, target: "_blank", rel: "noopener" }, "view on Explorer")]
                : null,
            ),
          ),
          f
            ? h(
                "p",
                { class: "result-line num" },
                `$${formatPrice(f.price, f.expo)}, band ${formatBand(f.bandBps)}, reserve ${formatUsdCents(f.reserveUsdCents)}`,
              )
            : null,
        );
      } else if (o.kind === "held_back") {
        replace(
          result,
          h(
            "p",
            { class: "note-amber" },
            `CoinGecko's price moved ${Math.round(o.moveBps / 100)}% since the last post. The program refuses a move that large until ${formatUtcTime(o.until)}, so the keeper held it back instead of sending a transaction that would fail.`,
          ),
        );
      } else if (o.kind === "refused") {
        replace(result, h("p", { class: "note-red" }, `The Bandline program refused the post: ${o.error}.`));
      } else if (o.kind === "no_price") {
        replace(
          result,
          h("p", { class: "note-red" }, "CoinGecko returned no price for this token just now."),
        );
      } else if (o.kind === "skipped") {
        replace(result, h("p", { class: "muted" }, `Nothing was posted (${o.why}).`));
      }
      void store.refresh();
    } catch (e) {
      replace(result, h("p", { class: "note-red" }, errorText(e)));
    } finally {
      button.disabled = false;
      button.textContent = "Pull a fresh price";
    }
  });

  const el = h(
    "section",
    { class: "panel", id: "pull" },
    title,
    h(
      "p",
      { class: "panel-intro" },
      "The server reads CoinGecko now, signs the quote and posts it. The program checks the signature and every guard before it stores anything.",
    ),
    form,
    result,
  );
  return {
    el,
    update: () => {
      (sel as HTMLSelectElement & { refill: () => void }).refill();
      setTitle();
    },
    select: (mint: string) => {
      sel.value = mint;
      setTitle();
    },
  };
}

/** A collateral amount worth about `usd` at the feed's price, rounded to two digits. */
export function suggestedAmount(row: TokenRow | undefined, usd: number): string {
  const f = row?.feed;
  if (!f || f.updates === "0") return "1000";
  const px = Number(f.price) * 10 ** f.expo;
  if (!(px > 0)) return "1000";
  const raw = usd / px;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 1);
  const rounded = Math.max(1, Math.round(raw / mag) * mag);
  return groupDigits(String(Math.round(rounded)));
}

/**
 * How the vault's limit grows with position size at this pool depth: the
 * value at the cautious price grows with the amount, what it sells for
 * doesn't. The first row is the program's own answer; the rest scale it.
 */
function sizeTable(quotedCents: bigint, reserveUsdCents: bigint, typed: string, row: TokenRow): HTMLElement {
  const base = Number(typed.replace(/[,\s_]/g, ""));
  const rows = [1n, 10n, 100n, 1000n].map((k) => {
    const q = quotedCents * k;
    const exit = exitValueCents(q, reserveUsdCents);
    const amt = Number.isFinite(base) ? groupDigits(String(Math.round(base * Number(k)))) : `${k}×`;
    return h(
      "tr",
      null,
      h("td", null, `${amt} ${tokenLabel(row)}`),
      h("td", { class: "r" }, formatDollars(q)),
      h("td", { class: "r" }, formatDollars(exit)),
      h("td", { class: "r" }, formatDollars((exit * 4_000n) / 10_000n)),
    );
  });
  return h(
    "div",
    { class: "table-wrap size-table" },
    h(
      "table",
      { class: "mini num" },
      h(
        "caption",
        null,
        "Bigger positions sell for less per token. The first row is the program's answer; the others scale it at the same price and pool.",
      ),
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", { scope: "col" }, "Amount"),
          h("th", { scope: "col", class: "r" }, "At the price"),
          h("th", { scope: "col", class: "r" }, "Sells for"),
          h("th", { scope: "col", class: "r" }, "Vault lends"),
        ),
      ),
      h("tbody", null, rows),
    ),
  );
}

/**
 * The check above was a simulation. This sends it for real, the way a lender
 * would use Bandline: a fresh CoinGecko price, verified, stored and read by the
 * vault in one transaction.
 */
function oneTransaction(store: FeedStore, row: TokenRow, units: bigint, cents: bigint): HTMLElement {
  const button = h(
    "button",
    { class: "btn", type: "button" },
    "Run it in one transaction with a fresh price",
  );
  const out = h("div", { class: "panel-result", "aria-live": "polite" });
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "Reading CoinGecko and sending one transaction";
    replace(out);
    try {
      const r = await api.pullAndBorrow(row.mint, units, cents);
      const o = r.outcome;
      const cluster = store.data?.cluster ?? "devnet";
      if (o.kind === "posted") {
        const f = r.feed;
        const url = explorerTx(o.signature, cluster);
        replace(
          out,
          h(
            "ol",
            { class: "steps num" },
            h(
              "li",
              null,
              `CoinGecko onchain price read and signed, ${f ? formatUtcTime(Number(f.observedTs)) : "just now"}`,
            ),
            h("li", null, "Ed25519 check, Bandline post and Bandline Vault's check, in one transaction"),
            h(
              "li",
              null,
              `Landed in slot ${f ? groupDigits(f.postedSlot) : "?"}`,
              url
                ? [" · ", h("a", { href: url, target: "_blank", rel: "noopener" }, "view on Explorer")]
                : null,
            ),
          ),
          h(
            "p",
            { class: "muted" },
            "The vault read a price that was verified and stored a moment earlier, in the same transaction.",
          ),
        );
      } else if (o.kind === "vault_refused") {
        replace(
          out,
          h(
            "p",
            { class: "note-red" },
            `With the fresh price the vault refuses (${o.reason}), so nothing was sent and no fee was paid.`,
          ),
        );
      } else if (o.kind === "held_back") {
        replace(
          out,
          h(
            "p",
            { class: "note-amber" },
            `CoinGecko's price moved ${Math.round(o.moveBps / 100)}% since the last post. The program refuses a move that large until ${formatUtcTime(o.until)}, so nothing was sent.`,
          ),
        );
      } else if (o.kind === "refused") {
        replace(out, h("p", { class: "note-red" }, `The Bandline program refused the post: ${o.error}.`));
      } else if (o.kind === "no_price") {
        replace(out, h("p", { class: "note-red" }, "CoinGecko returned no price for this token just now."));
      } else {
        replace(out, h("p", { class: "muted" }, `Nothing was sent (${o.why}). Try again in a few seconds.`));
      }
      void store.refresh();
    } catch (e) {
      replace(out, h("p", { class: "note-red" }, errorText(e)));
    } finally {
      button.disabled = false;
      button.textContent = "Run it in one transaction with a fresh price";
    }
  });
  return h("div", { class: "one-tx" }, button, out);
}

/** "Try to borrow": the demo vault judges a loan against the live feed. */
export function borrowPanel(store: FeedStore, initial: string | null) {
  const sel = tokenSelect(store, initial, "borrow-token");
  const amount = h("input", {
    id: "borrow-amount",
    inputmode: "decimal",
    autocomplete: "off",
    spellcheck: "false",
  });
  const usd = h("input", { id: "borrow-usd", inputmode: "decimal", autocomplete: "off", value: "500" });
  const button = h("button", { class: "btn", type: "submit" }, "Ask the vault");
  const result = h("div", { class: "panel-result", "aria-live": "polite" });
  const unit = h("span", { class: "unit" });
  let touched = false;
  amount.addEventListener("input", () => {
    touched = true;
  });
  const sync = () => {
    const row = store.token(sel.value);
    unit.textContent = row ? tokenLabel(row) : "";
    if (!touched) amount.value = suggestedAmount(row, 2000);
  };
  sel.addEventListener("change", () => {
    touched = false;
    sync();
    replace(result);
  });
  sync();

  const form = h(
    "form",
    { class: "panel-form borrow-form" },
    h("label", { for: "borrow-token" }, "Collateral token"),
    sel,
    h("label", { for: "borrow-amount" }, "Amount"),
    h("span", { class: "with-unit" }, amount, unit),
    h("label", { for: "borrow-usd" }, "Borrow (USD)"),
    h("span", { class: "with-unit" }, h("span", { class: "unit pre" }, "$"), usd),
    button,
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const row = store.token(sel.value);
    const data = store.data;
    if (!row || !data) return;
    const units = toBaseUnits(amount.value, row.decimals);
    const cents = toCents(usd.value);
    if (units === null) {
      replace(
        result,
        h(
          "p",
          { class: "note-red" },
          `Enter an amount of ${tokenLabel(row)}, with at most ${row.decimals} decimals.`,
        ),
      );
      return;
    }
    if (cents === null) {
      replace(result, h("p", { class: "note-red" }, "Enter a dollar amount to borrow, like 500."));
      return;
    }
    button.disabled = true;
    replace(result, h("p", { class: "muted" }, "Running the vault program against the live feed account."));
    try {
      const r = await api.checkBorrow(row.mint, units, cents);
      const figs = vaultFigures(r.logs);
      const heading = `Borrow ${formatDollars(cents).replace(/\.00$/, "")} against ${amount.value.trim()} ${tokenLabel(row)}`;
      const lines: Child[] = [];
      if (figs) {
        lines.push(
          h(
            "p",
            { class: "num" },
            `Collateral worth ${formatDollars(figs.quotedCents)} at the cautious price. Sold into the token's pool it would fetch ${formatDollars(figs.exitCents)}, and the vault lends up to 40% of that: ${formatDollars(figs.limitCents)}.`,
          ),
        );
        if (row.feed)
          lines.push(sizeTable(figs.quotedCents, BigInt(row.feed.reserveUsdCents), amount.value, row));
      }
      if (r.allowed) {
        replace(
          result,
          h(
            "div",
            { class: "verdict ok" },
            h("h3", null, heading),
            h("p", { class: "verdict-word" }, "Allowed by the vault program"),
            lines,
            oneTransaction(store, row, units, cents),
          ),
        );
      } else {
        replace(
          result,
          h(
            "div",
            { class: "verdict no" },
            h("h3", null, heading),
            h("p", { class: "verdict-word" }, "Refused by the vault program"),
            h("p", null, refusalSentence(r.reason, row, store.nowSecs(), data.vaultPolicy)),
            lines,
          ),
        );
      }
    } catch (e) {
      replace(result, h("p", { class: "note-red" }, errorText(e)));
    } finally {
      button.disabled = false;
    }
  });

  const el = h(
    "section",
    { class: "panel", id: "borrow" },
    h("h2", null, "Try to borrow against it"),
    h(
      "p",
      { class: "panel-intro" },
      "Bandline Vault is a demo lender on Solana. It reads the feed account on-chain, refuses a price that is old, thin, too uncertain or moving too fast, and values your collateral at what it would sell for. The check runs the program as a simulation, so nothing is signed or paid. An allowed borrow can then run for real in one transaction, with a fresh price.",
    ),
    form,
    result,
  );
  return {
    el,
    update: () => {
      (sel as HTMLSelectElement & { refill: () => void }).refill();
      sync();
    },
    select: (mint: string) => {
      sel.value = mint;
      touched = false;
      sync();
      replace(result);
    },
  };
}

/** One feed's strip chart with its headline numbers. */
export function feedChart(store: FeedStore, opts: { width: number; height: number; windowSecs: number }) {
  const head = h("div", { class: "chart-head" });
  const plot = h("div", { class: "chart-plot" });
  const caption = h(
    "figcaption",
    null,
    "Each dot is one signed post. The shaded band is how far a $1,000 trade would move the price at this liquidity. Triangles are moves held back during the cooldown.",
  );
  const el = h("figure", { class: "chart-card" }, head, plot, caption);
  let mint: string | null = null;
  let records: PostRecord[] = [];
  let timer: number | null = null;
  let meta: HTMLElement | null = null;
  let ticks = 0;

  const metaText = (row: TokenRow) => {
    const f = row.feed && row.feed.updates !== "0" ? row.feed : null;
    if (!f) return "";
    const age = store.nowSecs() - Number(f.observedTs);
    return `band ${formatBand(f.bandBps)} · reserve ${formatUsdCents(f.reserveUsdCents)} · ${formatAge(age)} old`;
  };

  const drawPlot = (row: TokenRow) => {
    const data = store.data;
    if (!data) return;
    replace(
      plot,
      renderChart(records, store.nowSecs(), {
        ...opts,
        maxAgeSecs: data.vaultPolicy.maxAgeSecs,
        label: `Strip chart of the last ${Math.round(opts.windowSecs / 60)} minutes of ${tokenLabel(row)} posts, with the price band and the vault's age limit`,
      }),
    );
  };

  const draw = () => {
    const row = mint ? store.token(mint) : undefined;
    const data = store.data;
    if (!row || !data) {
      replace(head, h("span", { class: "chart-title" }, store.error ?? "Loading"));
      replace(plot);
      return;
    }
    const f = row.feed && row.feed.updates !== "0" ? row.feed : null;
    meta = h("span", { class: "chart-meta num" }, metaText(row));
    replace(
      head,
      h("span", { class: "chart-title" }, link(`/feed/${row.mint}`, `${tokenLabel(row)} / USD`)),
      h("span", { class: "chart-price num" }, f ? `$${formatPrice(f.price, f.expo)}` : "not posted"),
      meta,
    );
    drawPlot(row);
  };

  /** Once a second: the age text, and the chart every five seconds. */
  const tick = () => {
    const row = mint ? store.token(mint) : undefined;
    if (!row) return;
    if (meta) meta.textContent = metaText(row);
    ticks += 1;
    if (ticks % 5 === 0) drawPlot(row);
  };

  const load = async () => {
    if (!mint) return;
    try {
      const r = await api.history(mint);
      if (r.mint === mint) records = r.records;
    } catch {
      // Keep the last chart; the table shows whether the server is reachable.
    }
    draw();
  };

  return {
    el,
    show(next: string | null) {
      if (next === mint) return;
      mint = next;
      records = [];
      draw();
      void load();
      if (timer === null) timer = window.setInterval(() => void load(), 15_000);
    },
    draw,
    tick,
    reload: load,
    stop() {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    },
  };
}
