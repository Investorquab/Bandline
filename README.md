# Tailfeed

**CoinGecko prices for any Solana token, inside Solana programs: a signed, liquidity-aware price feed that a program verifies on chain in the same transaction, with guards that refuse stale or thin prices.**

Any program can read a Tailfeed account and get a price with a low and high edge, a 30-minute average kept on chain, the token's mint, freeze and honeypot checks, and what a position would actually sell for in the token's pool. Or it gets a plain reason not to use it: the price is stale, the pool is too thin, the band is too wide, the price just moved fast, or the token can still be minted or frozen. Anyone can post a fresh price, but the program only stores one that the Tailfeed publisher signed from a CoinGecko read seconds earlier.

Built for Superteam's Long Tail hackathon (CoinGecko API x Solana), Trading & Financial Markets track. Runs on Solana devnet.

**Live:** https://tailfeed.185.7.81.139.sslip.io · **Code:** https://github.com/Investorquab/Tailfeed

![The Tailfeed feeds page: a live chart of one token with its band and age limit, and the table of live feeds with price, band, reserve, age and guard state](docs/screenshots/feeds.png)

|                       |                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Live page             | https://tailfeed.185.7.81.139.sslip.io (no wallet needed)                                                                                                                |
| Tailfeed program      | [`9V6CbyFA3p1VDvnQKFqUpVZ24DH3R2vVpxh1iTenE26y`](https://explorer.solana.com/address/9V6CbyFA3p1VDvnQKFqUpVZ24DH3R2vVpxh1iTenE26y?cluster=devnet)                        |
| Tailvault demo lender | [`HsVpEFnPXMgwfWZDsEsgkcjgUD8dWswZ1bMtpbEVF14x`](https://explorer.solana.com/address/HsVpEFnPXMgwfWZDsEsgkcjgUD8dWswZ1bMtpbEVF14x?cluster=devnet)                        |
| Network               | Solana devnet only                                                                                                                                                       |
| Price source          | CoinGecko API, onchain endpoints for Solana (pro API)                                                                                                                    |
| Stack                 | Anchor 1.2.2 programs built as SBPF v3, TypeScript SDK, Node server, Vite web page                                                                                       |
| Live results          | 2,426 signed posts across 27 tokens in the first 91 minutes, prices on chain a median 10 s after the CoinGecko read, 0 failed CoinGecko calls ([details](#live-results)) |
| Tests                 | 58 program, 20 SDK, 22 web, 44 server, all passing; `pnpm check` runs them                                                                                               |
| Security              | [internal audit](audit.md): 8 findings, all fixed and attacked again                                                                                                     |
| Licence               | [MIT](LICENSE)                                                                                                                                                           |

## Contents

- [Why this exists](#why-this-exists)
- [Try it in a minute](#try-it-in-a-minute)
- [What it does](#what-it-does)
- [Screens](#screens)
- [How it works](#how-it-works)
- [How CoinGecko API is used](#how-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [Live results](#live-results)
- [Read a feed](#read-a-feed)
- [Server API](#server-api)
- [Architecture](#architecture)
- [Security and trust](#security-and-trust)
- [Run it locally](#run-it-locally)
- [Deploy](#deploy)
- [Built during the hackathon](#built-during-the-hackathon)
- [Extend it](#extend-it)
- [Repository layout](#repository-layout)
- [Limitations](#limitations)
- [Credits and licence](#credits-and-licence)

## Why this exists

Long-tail tokens have data but no on-chain price that a program can trust.

- **The data exists.** CoinGecko tracks over 50 million tokens, and 39% of them are on Solana, its CEO said at Breakpoint 2026 ([KuCoin News](https://www.kucoin.com/news/flash/coingecko-ceo-reveals-39-of-50m-tracked-tokens-live-on-solana), [Solana Foundation](https://solana.com/ar/news/coingecko-backed-by-solana-foundation)). It reads them from their DEX pools, with each pool's reserve and volume.
- **Oracles don't carry it.** Switchboard, whose docs named Kamino, Jito, MarginFi and Drift as users, ended support on 25 September 2026, and protocols were pointed to Pyth and RedStone ([Solana Compass](https://solanacompass.com/news/switchboard-oracle-protocol-shuts-down-giving-solana-defi-six-days-to-migrate), [crypto.news](https://crypto.news/a-solana-oracles-support-ends-today-who-still-relies-on-its-prices/)). Pyth adds Solana memecoins to its paid Pyth Pro catalog one at a time ([Pyth price feeds](https://pyth.network/price-feeds)).
- **So programs can't accept these tokens safely.** A lender, a vault, an options or perps market that wants a token launched last month has two choices: skip it, or read CoinGecko off chain on its own server and ask everyone to trust that server.

Tailfeed puts that CoinGecko number on chain with what a program needs to decide whether to trust it: how old it is, how deep the pool is, how far a modest trade would move it, and what a position would really sell for.

The difference from a plain price shows on a large position. A $1M position in a token whose pool holds $1M is not worth $1M to a lender: sold into that pool it returns about $333K. Tailfeed's reader values it at that, so the demo lender offers about $133K against it, not $400K.

## Try it in a minute

1. Open https://tailfeed.185.7.81.139.sslip.io. The table shows live devnet feeds for long-tail Solana tokens: price, band, pool reserve, age and whether a lender may use it.
2. Press **Pull a fresh price**. The server reads CoinGecko, signs a quote and posts it in one transaction. The result links to the transaction on Solana Explorer: an Ed25519 signature check, then Tailfeed's post.
3. Press **Try to borrow against it** on a liquid token: allowed, with what the position would sell for at four sizes.
4. Pick a token marked **Thin** and check again: refused, with the reason named.
5. Open one token for its chart (each dot is one signed post, the band is shaded, the age limit is drawn) and the on-chain value next to CoinGecko's latest read.

No wallet is needed. The demo server pays the devnet fees, within rate limits.

## What it does

|                 |                                                                                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feeds           | One account per token mint: price, exponent, band, pool reserve, 24 h volume, last trade time (0 when CoinGecko gives none), CoinGecko read time, post time and slot, update count, decimals, token risk flags and a 30-minute moving average.                                              |
| Signed posts    | A post carries a quote signed by the publisher key and checked by Solana's Ed25519 program in the same transaction. Anyone can send it and pay the fee.                                                                                                                                     |
| Guards on chain | Refuses a quote older than 60 s, from the future, replayed, older than the last one, for another mint or program, or signed by another key. Refuses a move over 30% within 5 minutes of the last post, and risk flags with undefined bits.                                                  |
| Band            | Half-width = 25 bps + the move a $1,000 trade would cause in the pool, about 2 × $1,000 ÷ reserve. A $1M pool gets about 0.45%; a $20K pool about 10%.                                                                                                                                      |
| Average         | Updated on chain with every post: the new price pulls it `dt / (dt + 30 min)` of the way, and one post counts as 5 minutes at most, so neither a burst of posts nor one post after a quiet spell drags it.                                                                                  |
| Token checks    | Mint authority, freeze authority and honeypot, from CoinGecko's token info, signed in the quote. Each is reported, clear or unknown; a reader picks which to refuse.                                                                                                                        |
| Exit value      | What selling a position into the token's pool would return, from the signed reserve: `v × d ÷ (d + v)` with `d` half the reserve. Exact integer math, no overflow.                                                                                                                          |
| Reader          | A Rust helper and a TypeScript check return the low, mid, high and average price, the cautious low (lower of the band and the average) and the exit value, or why the feed shouldn't be used, under the reader's own limits.                                                                |
| Demo lender     | Tailvault values collateral at what it would sell for at the cautious low, lends up to 40% of that, and refuses stale (over 120 s), thin (under $25K reserve), wide (over 15%), fast-moving (over 20% from the average) and risky (live mint or freeze authority, reported honeypot) feeds. |
| Keeper          | Picks long-tail tokens from CoinGecko's trending Solana pools, plus a few thin ones from new pools, and posts when the price moves 0.5% or every 90 s. Holds back a jump the program would refuse.                                                                                          |
| Web page        | Live feed table, one chart per token with the band and limits, the average and token checks, "Pull a fresh price", a borrow check against the demo lender with what the position sells for at four sizes, counts, and a page for builders.                                                  |

## Screens

|                                                                                                                                                       |                                                                                                                            |                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ![One token's page: the strip chart of signed posts with the band, and the on-chain value next to CoinGecko's latest read](docs/screenshots/feed.png) | ![A pull that read CoinGecko, signed the quote and posted it on devnet, with its Explorer link](docs/screenshots/pull.png) | ![A borrow check refused by the Tailvault program because the token's pool is under the $25K floor](docs/screenshots/borrow-refused.png) |
| One token: each dot is a signed post, the band is shaded, the age limit is drawn, and the on-chain value sits next to CoinGecko's latest read.        | A visitor's pull: CoinGecko read, signed and posted in one transaction, with its Explorer link.                            | A borrow against a thin token, refused by the lender program with the reason named.                                                      |

## How it works

```mermaid
sequenceDiagram
    participant V as Visitor or keeper
    participant S as Tailfeed server
    participant CG as CoinGecko API
    participant ED as Ed25519 program
    participant TF as Tailfeed program
    participant P as Any reading program
    V->>S: pull or quote for a mint
    S->>CG: onchain token price, reserve, volume
    CG-->>S: price data
    S->>S: build the 118-byte quote and sign it
    S->>ED: transaction: signature check
    S->>TF: same transaction: post_update
    TF->>TF: read the check from the instructions sysvar, apply guards, write the feed
    P->>TF: read the feed account
    P->>P: check age, reserve and band under its own policy
```

1. **Sign.** The server reads CoinGecko for a mint and builds a 118-byte quote: price, exponent, the token's decimals, pool reserve, 24 h volume, the time CoinGecko was read, the mint, freeze and honeypot flags, the mint address and the Tailfeed program id. The publisher key signs it.
2. **Pull.** Anyone sends one transaction with two instructions: Solana's Ed25519 signature check, then Tailfeed's `post_update`. A builder can add their own instruction right after, so the price is fresh in the same transaction that uses it.
3. **Check.** Tailfeed reads the signature check through the instructions sysvar. It must sit directly before the post, hold exactly one signature, and point at the quote inside that same instruction, so a signature over other bytes can't be passed off. Then the guards run, and the feed account for that mint is written.
4. **Read.** Any program reads the feed account with its own limits: maximum age, minimum reserve, widest band, largest gap from the average and which token checks to refuse.

The publisher key only signs. It holds no SOL and sends no transactions.

## How CoinGecko API is used

Every value in a feed comes from CoinGecko. Five onchain endpoints are used:

| Endpoint                                                                                                                                    | What Tailfeed takes from it                                              | Where it goes                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` with `include_total_reserve_in_usd`, `include_24hr_vol`, `include_market_cap` | price, total reserve in USD, 24 h volume                                 | signed into every quote; the reserve sets the band and the exit value                               |
| `GET /onchain/networks/solana/tokens/{address}/info`                                                                                        | `mint_authority`, `freeze_authority`, `is_honeypot`                      | signed into every quote as risk flags; cached 6 h per token, retried after 10 min when a read fails |
| `GET /onchain/networks/solana/trending_pools`                                                                                               | long-tail tokens inside a reserve range, skipping majors and stablecoins | the keeper's token list                                                                             |
| `GET /onchain/networks/solana/new_pools`                                                                                                    | a few tokens under the lender's $25K floor                               | shows the thin-liquidity refusal on real data                                                       |
| `GET /onchain/networks/solana/tokens/multi/{addresses}`                                                                                     | symbol, name, decimals, image                                            | the page, and the decimals signed with the price; a token without decimals is skipped               |

- One price read covers every tracked token at once (up to 100 addresses), so the keeper spends one call per pass. Visitors' pulls share a read per token for a few seconds and stop at an hourly budget.
- The key lives only in the server's environment file and is sent only in the `x-cg-pro-api-key` header. It is not in the repository, the page or the logs.
- Attribution follows CoinGecko's guide: each table of CoinGecko data carries "Data powered by" with the CoinGecko API logo linked to the API page, and the footer says "Powered by CoinGecko API".
- CoinGecko's simple token price gives no last trade time for these tokens, so that field stays 0 and the time of the read is used for freshness.

## How Solana is used

- **Two Anchor programs.** Tailfeed stores feeds and enforces the guards. Tailvault is a sample lender that reads a feed inside its own instruction and decides how much it would lend.
- **Ed25519 verification by introspection.** Solana's Ed25519 program checks the publisher's signature, and Tailfeed reads that check through the instructions sysvar in the same transaction. Nobody has to trust the server's word that a price was signed.
- **One account per mint.** Each feed sits at a program address derived from its mint, so any program finds it without a registry, and checks the owner and address before use.
- **State on chain.** The 30-minute average and the update count are kept in the feed account and moved by the program, not by the server.
- **Safe setup.** Only the program's upgrade authority can run setup, so nobody can take over the config between deploy and setup.
- **SBPF v3.** Devnet has refused to deploy v0, v1 and v2 programs since SIMD-0500; both programs are built as v3.

## Live results

From the live devnet deployment, counted by the server and by the feed accounts on chain, between 09:33 and 11:05 UTC on 14 December 2026:

|                                  |                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Tokens tracked                   | 27, picked from CoinGecko's trending and new Solana pools                             |
| Signed posts on chain            | 2,426 (sum of the 27 feed accounts' update counts)                                    |
| CoinGecko read to price on chain | median 10 s, 90% within 19 s (last 2,000 posts)                                       |
| CoinGecko calls                  | 207, none failed                                                                      |
| Jumps held back by the keeper    | 9 (the program would refuse them inside the 5-minute cooldown)                        |
| Posts refused by the program     | 7: 6 quotes older than 60 s during the start-up burst, 1 not newer than the last post |
| Lender's view at 11:05 UTC       | 23 tokens usable, 4 refused as thin                                                   |

Tested by hand on the live page the same morning: a visitor's pull landed on chain; a borrow of $0.50 against 1,000 tokens worth $1.84 was allowed (limit 73 cents); $100 against the same was refused as too large; a token whose price jumped 57% was held back by the keeper and refused by the lender as stale until the cooldown passed.

## Read a feed

Rust (Anchor), with the reader in `programs/tailfeed`:

```rust
let policy = Policy {
    max_age_secs: 120,
    min_reserve_usd: 25_000,
    max_band_bps: 1_500,
    max_ema_gap_bps: 2_000,
    refuse_risk: risk::MINT_AUTHORITY | risk::FREEZE_AUTHORITY | risk::HONEYPOT,
};
let view = reader::check(&ctx.accounts.feed, now, &policy)
    .map_err(|_| error!(MyError::PriceNotUsable))?;
// What the position sells for in the pool, at the lower of the band and the average.
let price = view.cautious_low_e18();
let value_cents = view.exit_value_cents(amount, price).ok_or(error!(MyError::Overflow))?;
```

Check that the feed account is owned by Tailfeed, sits at the address for its mint, and that `feed.decimals` matches the mint. The builders page on the site has the full accounts struct.

TypeScript, with `@tailfeed/sdk` from `packages/sdk`:

```ts
const info = await conn.getAccountInfo(feedPda(new PublicKey(MINT)));
const verdict = check(decodeFeed(info.data), Math.floor(Date.now() / 1000), {
  maxAgeSecs: 120,
  minReserveUsd: 25_000,
  maxBandBps: 1_500,
  maxEmaGapBps: 2_000,
  refuseRisk: RISK.MINT_AUTHORITY | RISK.FREEZE_AUTHORITY | RISK.HONEYPOT,
});
// verdict.ok: view.lowE18, view.midE18, view.highE18, view.emaE18; vaultLimit(view, amount)
```

To use a fresh price inside your own transaction, ask `GET /api/quote?mint=` for a signed quote and its two instructions, and put them right before the instruction that reads the feed.

## Server API

| Route                    | What it returns                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `GET /api/feeds`         | Every tracked token: on-chain feed, the demo lender's verdict, the latest CoinGecko read, keeper status |
| `GET /api/history?mint=` | The token's recent posts and held-back moves, for the chart                                             |
| `GET /api/stats`         | Posts, refusals by reason, CoinGecko calls, time from read to landing                                   |
| `GET /api/quote?mint=`   | A signed quote and the two instructions to post it yourself                                             |
| `POST /api/pull`         | `{ "mint": ... }`: reads CoinGecko and posts now, with the server paying the devnet fee                 |
| `POST /api/check-borrow` | `{ "mint", "collateralAmount", "borrowUsdCents" }`: simulates the demo lender's check                   |
| `GET /api/health`        | `{ "ok": true }`                                                                                        |

Pulls and quotes are rate limited per address, per minute and per hour, and share one CoinGecko read per token for a few seconds. The limits are settings in `apps/server/.env.example`.

## Architecture

```mermaid
flowchart LR
    CG[CoinGecko API] --> SV[Server: keeper, signer, relayer, API]
    SV -->|signed quote + post| TF[Tailfeed program]
    B[Builder's own transaction] -->|quote from /api/quote| TF
    TF --> FA[(Feed account per mint)]
    FA --> TV[Tailvault demo lender]
    FA --> AP[Any program or client]
    SV --> WEB[Web page]
```

- `programs/tailfeed`: the feed program, the Rust reader and the band math.
- `programs/tailvault`: the demo lender.
- `packages/sdk`: quote encoding, signing, account decoding, instructions and the reader check, sharing test vectors with Rust.
- `apps/server`: CoinGecko client, token picking, keeper, signer, relayer and the HTTP API; also serves the web page. It exists because the CoinGecko key and the publisher key must stay off the page, and because visitors without a wallet need someone to pay devnet fees.
- `apps/web`: the page, plain TypeScript with no framework.

## Security and trust

- **Who you trust.** CoinGecko is the data source and the Tailfeed publisher key signs. A program that reads a feed trusts that key, as with any first-party oracle, and chooses its own age, reserve and band limits on top.
- **Keys.** The server holds the publisher key (signs quotes, no SOL) and the relayer key (pays devnet fees for visitors' pulls) from files outside the repository. The admin key that deployed the programs and ran setup is not on the running service. The server never asks a visitor for a wallet or a key.
- **If the publisher key leaked,** feeds could carry false prices until the admin sets a new publisher with `set-publisher`.
- **Audit.** The [internal audit](audit.md) lists what was attacked, the 8 findings and their fixes, and the risks that remain. Examples fixed: an outsider could set up the program before the owner, a token's decimals weren't signed with the price, visitors could spend the demo server's devnet SOL with repeated pulls, and a jump after a quiet spell could drag the average past the lender.
- **What would remove the publisher key:** if CoinGecko signed its own responses, a program could check CoinGecko's signature directly. That isn't built; today the publisher key is the trust point.

## Run it locally

Needs Node 22, pnpm 10, Rust 1.89, the Agave 3.1.8 Solana tools for `cargo-build-sbf` (Agave 4 no longer ships it) and Agave 4.5 for `solana` and `solana-test-validator`. The programs build as SBPF v3 with platform tools v1.58. The Anchor CLI comes from the workspace.

Install and build:

```bash
pnpm install
```

```bash
pnpm programs:build
```

Run every check (lint, types, program tests, SDK, web and server tests against a local validator, and the web build):

```bash
pnpm check
```

See the page with made-up tokens on a local validator, with no CoinGecko key and no network:

```bash
pnpm build && pnpm --filter @tailfeed/server local-demo
```

It serves the page on http://127.0.0.1:8787. The demo tokens are named TESTA to TESTG; one is thin, one jumps and cools down, one goes stale, and one still has a mint authority.

Run against CoinGecko and devnet:

1. Make three keypairs outside the repository with `solana-keygen new`: admin, publisher and relayer.
2. Deploy both programs with the admin key and run setup once (see [deploy/README.md](deploy/README.md)).
3. Copy `apps/server/.env.example` to a file outside the repository. It lists every setting with a comment and holds no real keys. Fill in at least `COINGECKO_API_KEY`, `RPC_URL`, `PUBLISHER_KEYPAIR` and `RELAYER_KEYPAIR`.
4. Start the server with it:

```bash
set -a && . /path/to/tailfeed.env && set +a && pnpm --filter @tailfeed/server start
```

## Deploy

See [deploy/README.md](deploy/README.md): devnet program deploy and setup, then the server behind Caddy under systemd, with a release script that backs up the data, builds as the service user and rolls back if the new release doesn't answer, and a verify script.

## Built during the hackathon

Tailfeed is a new project. The first commit is from 13 December 2026, and everything in this repository was built from then on:

| Date (UTC) | What was built                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13 Dec     | Workspace and check script; the Tailfeed program with signed pulls and guards; Tailvault; the TypeScript SDK with test vectors shared with Rust; the server (signer, relayer, keeper, API); a local demo; the web page |
| 13 Dec     | Internal attack audit and its fixes (F-1 to F-7), README, licence and deploy kit                                                                                                                                       |
| 13 Dec     | Exit value, the on-chain 30-minute average and signed token risk flags; audit finding F-8 fixed                                                                                                                        |
| 14 Dec     | Rebuilt as SBPF v3 for devnet; deployed to devnet; server live behind Caddy; CoinGecko attribution with the logo next to the data; GeckoTerminal token icons                                                           |

The full history is in the commit log.

## Extend it

- **Read a feed in your program:** copy the reader call above and set your own policy.
- **Track another token:** list mints in `TOKENS`, or widen `PICK_COUNT` and the reserve range.
- **Another price source:** produce the same 118-byte quote (see `packages/sdk/src/quote.ts`) and sign it with the publisher key.

## Repository layout

```
programs/tailfeed     feed program, reader, tests (LiteSVM)
programs/tailvault    demo lender and its tests
packages/sdk          TypeScript SDK and shared test vectors
apps/server           keeper, signer, relayer, API, local demo
apps/web              web page
deploy                server deploy kit
docs/screenshots      screenshots of the live page
audit.md              internal audit
```

## Limitations

- Devnet only. Not audited by a third party.
- One publisher key. If it leaks, feeds can carry false prices until the admin sets a new publisher.
- Prices come from CoinGecko's pool data. Someone who moves a thin pool moves the price; the band, the step limit, the cooldown and the vault's limit on the gap from the average slow this, but a push held for long enough gets through.
- The exit value assumes one constant-product pool holding the reported reserve, before fees. Several pools make it cautious; concentrated liquidity can be shallower far from the price, so a very large sale may return less than the estimate.
- Token checks are CoinGecko's answers, signed by the same publisher key. They don't cover Token-2022 extensions such as transfer fees or a permanent delegate.
- After a long outage a large real move waits for the average to catch up (about 20 minutes at the keeper's pace for a 50% move) before the demo lender accepts it.
- A caller can request several quotes within the 60 s age limit and post the one they prefer.
- Visitors' pulls and quotes stop at hourly caps, so a flood can make them wait until the next hour. The keeper keeps posting.
- The counts on the page restart when the server restarts; the update count in each feed account doesn't.
- Tailvault only checks a borrow. It holds no funds and makes no loans.

## Credits and licence

- Prices and pool data: [CoinGecko API](https://www.coingecko.com/en/api/?utm_source=tailfeed&utm_medium=referral). The CoinGecko API logo is CoinGecko's, used unaltered as its attribution guide asks.
- Fonts: Barlow and Barlow Semi Condensed by Jeremy Tribby, SIL Open Font License 1.1, through Fontsource.
- Libraries: Anchor, @solana/web3.js, Vite, vitest, happy-dom, LiteSVM, ed25519-dalek, Biome.
- Code: [MIT](LICENSE).
