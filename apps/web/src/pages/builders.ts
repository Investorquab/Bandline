import { h, replace } from "../dom.js";
import { formatAge, formatBand, groupDigits } from "../format.js";
import type { Page } from "../main.js";

function codeBlock(label: string, code: string): HTMLElement {
  const copy = h("button", { class: "btn small", type: "button" }, "Copy");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Select and copy";
    }
    window.setTimeout(() => {
      copy.textContent = "Copy";
    }, 2000);
  });
  return h(
    "div",
    { class: "code" },
    h("div", { class: "code-head" }, h("span", null, label), copy),
    h("pre", null, h("code", null, code)),
  );
}

const TS_READ = `import { Connection, PublicKey } from "@solana/web3.js";
import { check, decodeFeed, feedPda, RISK, vaultLimit } from "@tailfeed/sdk";

const conn = new Connection("https://api.devnet.solana.com");
const info = await conn.getAccountInfo(feedPda(new PublicKey(MINT)));
if (!info) throw new Error("No feed for this token yet");

const verdict = check(decodeFeed(info.data), Math.floor(Date.now() / 1000), {
  maxAgeSecs: 120,
  minReserveUsd: 25_000,
  maxBandBps: 1_500,
  maxEmaGapBps: 2_000,
  refuseRisk: RISK.MINT_AUTHORITY | RISK.FREEZE_AUTHORITY | RISK.HONEYPOT,
});
// verdict.ok: view.lowE18, view.midE18, view.highE18, view.emaE18 (USD, 18 decimals)
// vaultLimit(view, amount): what the collateral sells for in the pool, and 40% of it
// otherwise verdict.refusal.kind: stale, thin_liquidity, band_too_wide,
// token_risk, moving_fast, never_posted`;

const RUST_READ = `use anchor_spl::token::Mint;
use tailfeed::{reader::{self, Policy}, risk, Feed, FEED_SEED};

#[derive(Accounts)]
pub struct Borrow<'info> {
    pub collateral_mint: Account<'info, Mint>,
    // Owned by Bandline, at the address for its mint, and for the token you expect.
    #[account(
        seeds = [FEED_SEED, feed.mint.as_ref()],
        bump = feed.bump,
        seeds::program = tailfeed::ID,
        constraint = feed.mint == collateral_mint.key(),
        constraint = feed.decimals == collateral_mint.decimals,
    )]
    pub feed: Account<'info, Feed>,
}

let policy = Policy {
    max_age_secs: 120,
    min_reserve_usd: 25_000,
    max_band_bps: 1_500,
    max_ema_gap_bps: 2_000,
    refuse_risk: risk::MINT_AUTHORITY | risk::FREEZE_AUTHORITY | risk::HONEYPOT,
};
let now = Clock::get()?.unix_timestamp;
let view = reader::check(&ctx.accounts.feed, now, &policy)
    .map_err(|_| error!(MyError::PriceNotUsable))?;
// Value collateral with the decimals Bandline signed, not ones a caller passes,
// at the lower of the band and the 30-minute average, and at what selling all
// of it into the signed pool reserve would return:
let price = view.cautious_low_e18();
let value_cents = view.exit_value_cents(amount, price).ok_or(error!(MyError::Overflow))?;
// Take debt at view.cautious_high_e18().`;

function quoteSnippet(origin: string): string {
  return `import { PublicKey, TransactionInstruction } from "@solana/web3.js";

const q = await fetch("${origin}/api/quote?mint=" + MINT).then((r) => r.json());
const ixs = q.instructions.map((i) => new TransactionInstruction({
  programId: new PublicKey(i.programId),
  keys: i.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })),
  data: Buffer.from(i.data, "base64"),
}));
// Put both first in your own transaction, then the instruction that reads
// the feed. Your wallet pays the fee; the publisher only signed the price.`;
}

const LAYOUT: [string, string, string][] = [
  ["0", "8", 'tag "TAILFD03"'],
  ["8", "32", "Bandline program id"],
  ["40", "32", "token mint"],
  ["72", "8", "price, u64"],
  ["80", "4", "exponent, i32 (price × 10^exponent USD)"],
  ["84", "8", "pool reserve, USD cents, u64"],
  ["92", "8", "24 h volume, USD cents, u64"],
  ["100", "8", "last trade time, i64 (0 when CoinGecko gives none)"],
  ["108", "8", "time CoinGecko was read, i64"],
  ["116", "1", "token decimals, u8 (at most 18, and the same on every post)"],
  [
    "117",
    "1",
    "risk flags, u8: bit 0 mint authority, 1 freeze authority, 2 honeypot; bits 4 to 6 the same checks unknown",
  ],
];

export const buildersPage: Page = (root, store) => {
  const ids = h("dl", { class: "keys" });
  const trust = h("div", { class: "trust" });

  root.append(
    h(
      "section",
      { class: "plain" },
      h("h1", null, "For builders"),
      h(
        "p",
        { class: "lede" },
        "Any Solana program can read a Bandline account. The reader returns the price with a low and high edge, or tells you why it shouldn't be used. The SDK and the Rust reader are in the repository: packages/sdk and programs/tailfeed.",
      ),
    ),
    h("section", { class: "block" }, h("h2", null, "Program addresses"), ids),
    h(
      "section",
      { class: "block" },
      h("h2", null, "Read a feed in your program"),
      codeBlock("Rust, Anchor 1.2", RUST_READ),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "Read a feed from TypeScript"),
      codeBlock("TypeScript", TS_READ),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "Post a fresh price yourself"),
      h(
        "p",
        null,
        "Ask the server for a signed quote and put its two instructions at the start of your own transaction: the Ed25519 signature check, then the Bandline post. Your next instruction reads a price that is seconds old.",
      ),
      codeBlock("TypeScript", quoteSnippet(window.location.origin)),
    ),
    h(
      "section",
      { class: "block" },
      h("h2", null, "The signed message"),
      h(
        "p",
        null,
        "118 bytes, little-endian. The program rejects any other length, tag, program id or mint, decimals that differ from the feed's first post, and risk flags with undefined bits.",
      ),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          { class: "mini num" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", { scope: "col" }, "Offset"),
              h("th", { scope: "col" }, "Bytes"),
              h("th", { scope: "col" }, "Field"),
            ),
          ),
          h(
            "tbody",
            null,
            LAYOUT.map(([o, n, f]) => h("tr", null, h("td", null, o), h("td", null, n), h("td", null, f))),
          ),
        ),
      ),
    ),
    h("section", { class: "block" }, h("h2", null, "What you are trusting"), trust),
  );

  const draw = () => {
    const d = store.data;
    if (!d) return;
    replace(
      ids,
      h("dt", null, "Bandline program"),
      h("dd", null, d.program),
      h("dt", null, "Bandline Vault (demo lender)"),
      h("dd", null, d.vaultProgram),
      h("dt", null, "Publisher key"),
      h("dd", null, d.publisher),
      h("dt", null, "Feed address"),
      h("dd", null, 'PDA of ["feed", mint] under the Bandline program'),
    );
    const g = d.guards;
    replace(
      trust,
      h(
        "p",
        null,
        "Bandline trusts one publisher key, held by the Bandline server, which reads CoinGecko's onchain API. The program can't see CoinGecko itself. It checks that every price is:",
      ),
      h(
        "ul",
        null,
        h(
          "li",
          null,
          "signed by the publisher key in the config, through Solana's Ed25519 program in the same transaction;",
        ),
        h("li", null, "for this program and this token;"),
        h("li", null, "newer than the price already stored;"),
        g ? h("li", null, `read from CoinGecko less than ${formatAge(g.maxQuoteAgeSecs)} ago;`) : null,
        g
          ? h(
              "li",
              null,
              `no more than ${groupDigits(String(g.maxMoveBps / 100))}% away from the last price if that one is under ${formatAge(g.moveCooldownSecs)} old.`,
            )
          : null,
      ),
      h(
        "p",
        null,
        g
          ? `The band is ${formatBand(g.bandBaseBps).slice(1)} plus 2 × $${groupDigits(String(g.bandRefTradeUsd))} ÷ pool reserve, roughly how far a $${groupDigits(String(g.bandRefTradeUsd))} trade moves the price. Thin pools get wide bands. `
          : "",
        "Someone holding the publisher key could post false prices within those limits; the admin can replace the key. Devnet only, and not audited by a third party.",
      ),
    );
  };
  const off = store.subscribe(draw);
  draw();
  return () => off();
};
