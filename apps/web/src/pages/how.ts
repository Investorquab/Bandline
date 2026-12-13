import { h, replace } from "../dom.js";
import { formatAge, formatBand, groupDigits } from "../format.js";
import type { Page } from "../main.js";
import { link } from "../router.js";

export const howPage: Page = (root, store) => {
  const guards = h("tbody");
  const reader = h("tbody");

  root.append(
    h(
      "section",
      { class: "plain" },
      h("h1", null, "How it checks"),
      h(
        "p",
        { class: "lede" },
        "A price reaches a Solana program in one transaction with three instructions. If any check fails, the whole transaction fails and nothing is stored or used.",
      ),
    ),
    h(
      "ol",
      { class: "flow" },
      h(
        "li",
        null,
        h("h3", null, "Ed25519 signature check"),
        h(
          "p",
          null,
          "Solana's built-in Ed25519 program verifies the publisher's signature over the 117-byte quote: price, the token's decimals, pool reserve, 24 h volume, the time CoinGecko was read, the token and the Tailfeed program id.",
        ),
      ),
      h(
        "li",
        null,
        h("h3", null, "Tailfeed post"),
        h(
          "p",
          null,
          "Tailfeed reads the instruction just before it, through the instructions sysvar, and accepts it only if it holds exactly one signature, made by the publisher key in its config, over that same message. Then it runs the guards below and stores the price with its band.",
        ),
      ),
      h(
        "li",
        null,
        h("h3", null, "Your program reads the feed"),
        h(
          "p",
          null,
          "A consumer such as Tailvault reads the feed account with Tailfeed's reader and its own limits. ",
          link("/borrow", "Try it with the demo lender"),
          ".",
        ),
      ),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "What the Tailfeed program refuses"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          { class: "mini" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", { scope: "col" }, "Check"),
              h("th", { scope: "col" }, "Setting"),
              h("th", { scope: "col" }, "What it stops"),
            ),
          ),
          guards,
        ),
      ),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "What the reader refuses"),
      h("p", null, "These limits belong to the program that uses the price. These are the demo lender's."),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          { class: "mini" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", { scope: "col" }, "Check"),
              h("th", { scope: "col" }, "Setting"),
              h("th", { scope: "col" }, "Why"),
            ),
          ),
          reader,
        ),
      ),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "Limits"),
      h(
        "ul",
        null,
        h("li", null, "Runs on Solana devnet only. The programs have not been audited by a third party."),
        h(
          "li",
          null,
          "One publisher key signs every price. The program can't see CoinGecko, so it trusts that key within the limits above.",
        ),
        h(
          "li",
          null,
          "Prices are as fresh as CoinGecko's onchain data, which follows trades on Solana DEX pools, plus the seconds it takes to post.",
        ),
        h(
          "li",
          null,
          "Tokens are picked from CoinGecko's trending and new Solana pools when the server starts.",
        ),
      ),
    ),
  );

  const draw = () => {
    const d = store.data;
    if (!d) return;
    const g = d.guards;
    const row = (a: string, b: string, c: string) =>
      h("tr", null, h("td", null, a), h("td", { class: "num" }, b), h("td", null, c));
    replace(
      guards,
      row("Signed by the publisher", "one key in the config", "Prices nobody at Tailfeed signed."),
      row(
        "For this program and this token",
        "in the signed message",
        "A quote for one token or deployment replayed on another.",
      ),
      row(
        "Newer than the stored price",
        "time CoinGecko was read",
        "Replaying an older quote over a newer one.",
      ),
      row(
        "Fresh when posted",
        g ? `under ${formatAge(g.maxQuoteAgeSecs)}` : "",
        "Holding a signed quote and posting it later.",
      ),
      row(
        "No sudden jump",
        g ? `${groupDigits(String(g.maxMoveBps / 100))}% within ${formatAge(g.moveCooldownSecs)}` : "",
        "One bad read, or a pool pushed for a moment, replacing a good price.",
      ),
      row(
        "Band from liquidity",
        g
          ? `${formatBand(g.bandBaseBps).slice(1)} + 2 × $${groupDigits(String(g.bandRefTradeUsd))} ÷ reserve`
          : "",
        "Treating a thin pool's price as exact.",
      ),
    );
    const p = d.vaultPolicy;
    replace(
      reader,
      row("Age", `under ${p.maxAgeSecs} s`, "A feed nobody has updated."),
      row(
        "Pool reserve",
        `at least $${groupDigits(String(p.minReserveUsd))}`,
        "Prices that a small trade can move.",
      ),
      row("Band", `at most ${formatBand(p.maxBandBps).slice(1)}`, "Prices too uncertain to lend against."),
      row("Loan size", "40% of value at the low edge", "Lending close to the collateral's value."),
    );
  };
  const off = store.subscribe(draw);
  draw();
  return () => off();
};
