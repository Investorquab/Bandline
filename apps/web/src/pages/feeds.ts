import { borrowPanel, coinGeckoCredit, feedChart, feedsTable, pullPanel } from "../components.js";
import { h } from "../dom.js";
import { formatAge } from "../format.js";
import type { Page } from "../main.js";
import { featuredMint } from "../store.js";

export const feedsPage: Page = (root, store) => {
  const chart = feedChart(store, { width: 520, height: 220, windowSecs: 3600 });
  const table = feedsTable(store);
  const pull = pullPanel(store, null);
  const borrow = borrowPanel(store, null);
  const tableNote = h("span", { class: "muted" });

  const pullNow = h("button", { class: "btn primary", type: "button" }, "Pull a fresh price");
  const tryBorrow = h("button", { class: "btn", type: "button" }, "Try to borrow against it");
  let featured: string | null = null;

  pullNow.addEventListener("click", () => {
    if (featured) pull.select(featured);
    pull.el.scrollIntoView({ behavior: "smooth", block: "center" });
    pull.el.querySelector("form")?.requestSubmit();
  });
  tryBorrow.addEventListener("click", () => {
    if (featured) borrow.select(featured);
    borrow.el.scrollIntoView({ behavior: "smooth", block: "center" });
    borrow.el.querySelector<HTMLInputElement>("#borrow-amount")?.focus({ preventScroll: true });
  });

  root.append(
    h(
      "section",
      { class: "hero" },
      h(
        "div",
        { class: "hero-text" },
        h("h1", null, "CoinGecko prices that Solana programs can check"),
        h(
          "p",
          { class: "lede" },
          "Each update is signed from CoinGecko's onchain data and verified by the Bandline program in the same transaction that stores it. The program refuses a price that is old or jumps too far at once, and a reader refuses one that sits on thin liquidity.",
        ),
        h("div", { class: "actions" }, pullNow, tryBorrow),
        h("p", { class: "muted small" }, "No wallet needed. The demo pays devnet fees for you."),
      ),
      chart.el,
    ),
    h(
      "section",
      { class: "block" },
      h("div", { class: "block-head" }, h("h2", null, "Live feeds"), tableNote),
      table.el,
      coinGeckoCredit(),
    ),
    h("section", { class: "panels" }, pull.el, borrow.el),
  );

  const update = () => {
    const data = store.data;
    if (data && featured === null) {
      featured = featuredMint(data);
      if (featured) {
        pull.select(featured);
        borrow.select(featured);
      }
    }
    chart.show(featured);
    chart.draw();
    table.update();
    pull.update();
    borrow.update();
    if (data) {
      const k = data.keeper;
      tableNote.textContent = k?.enabled
        ? `${data.tokens.length} feeds · the keeper looks every ${k.intervalSecs} s and posts after ${formatAge(k.heartbeatSecs)} or a ${(k.moveBps / 100).toFixed(1)}% move`
        : `${data.tokens.length} feeds`;
    }
  };
  const off = store.subscribe(update);
  const tick = window.setInterval(() => {
    table.tick();
    chart.tick();
  }, 1000);
  update();

  return () => {
    off();
    window.clearInterval(tick);
    chart.stop();
  };
};
