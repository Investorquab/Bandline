import { borrowPanel, guardBadge, tokenCell } from "../components.js";
import { h, replace } from "../dom.js";
import { formatBand, groupDigits } from "../format.js";
import { guardState } from "../guard.js";
import type { Page } from "../main.js";
import { featuredMint } from "../store.js";

export const borrowPage: Page = (root, store) => {
  const panel = borrowPanel(store, null);
  const picks = h("div", { class: "quick-picks" });
  const rules = h("ol", { class: "rules" });
  let chosen = false;

  root.append(
    h(
      "section",
      { class: "plain" },
      h("h1", null, "Try a borrow"),
      h(
        "p",
        { class: "lede" },
        "Bandline Vault is the kind of program Bandline is for: a lender that wants a price for a token no oracle lists. It reads the feed account, checks it, and values your collateral at what selling all of it into the token's pool would return.",
      ),
    ),
    h(
      "section",
      { class: "block two" },
      panel.el,
      h(
        "div",
        null,
        h("h2", null, "The vault's rules"),
        rules,
        h("h2", null, "One token in each state"),
        picks,
      ),
    ),
  );

  const draw = () => {
    const data = store.data;
    if (!data) return;
    const p = data.vaultPolicy;
    replace(
      rules,
      h("li", null, `The price was read from CoinGecko less than ${p.maxAgeSecs} s ago.`),
      h("li", null, `The token's pools hold at least $${groupDigits(String(p.minReserveUsd))}.`),
      h("li", null, `The band is no wider than ${formatBand(p.maxBandBps)}.`),
      h(
        "li",
        null,
        "CoinGecko reports no mint authority, no freeze authority and no honeypot for the token. An unknown answer is shown but doesn't block.",
      ),
      h("li", null, `The price is within ${p.maxEmaGapBps / 100}% of its 30-minute average.`),
      h(
        "li",
        null,
        "The loan is at most 40% of what the collateral would sell for in the token's pool, at the lower of the price and its average.",
      ),
    );
    // One example per guard state, so the refusals are one click away.
    const seen = new Set<string>();
    const rows = data.tokens.filter((t) => {
      const k = guardState(t, store.nowSecs(), p).kind;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    replace(
      picks,
      rows.map((t) => {
        const b = h("button", { class: "pick", type: "button" }, tokenCell(t, false), guardBadge(t, store));
        b.addEventListener("click", () => {
          panel.select(t.mint);
          panel.el.querySelector<HTMLInputElement>("#borrow-amount")?.focus();
        });
        return b;
      }),
    );
    panel.update();
    if (!chosen) {
      const m = featuredMint(data);
      if (m) {
        panel.select(m);
        chosen = true;
      }
    }
  };

  const off = store.subscribe(draw);
  draw();
  return () => off();
};
