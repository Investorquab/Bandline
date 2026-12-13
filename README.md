# Tailfeed

**A pull price feed for Solana tokens that no oracle lists, built from CoinGecko's onchain prices.**

Any program can read a Tailfeed account and get a price with a low and high edge, or a plain reason not to use it: the price is stale, the pool is too thin, or the band is too wide. Anyone can post a fresh price, but the program only stores one that the Tailfeed publisher signed from a CoinGecko read seconds earlier, and refuses jumps it can't trust.

Built for Superteam's Long Tail hackathon (CoinGecko API x Solana), Trading & Financial Markets track. Runs on Solana devnet.

|                       |                                                                            |
| --------------------- | -------------------------------------------------------------------------- |
| Tailfeed program      | `9V6CbyFA3p1VDvnQKFqUpVZ24DH3R2vVpxh1iTenE26y`                             |
| Tailvault demo lender | `HsVpEFnPXMgwfWZDsEsgkcjgUD8dWswZ1bMtpbEVF14x`                             |
| Network               | Solana devnet only                                                         |
| Price source          | CoinGecko API, onchain token price for Solana (pro API)                    |
| Stack                 | Anchor 1.2.2 programs, TypeScript SDK, Node server, Vite web page          |
| Tests                 | 38 program, 16 SDK, 17 web, 41 server, all passing; `pnpm check` runs them |
| Security              | [internal audit](audit.md): 7 findings, all fixed and attacked again       |
| Licence               | [MIT](LICENSE)                                                             |

## Contents

- [Why this exists](#why-this-exists)
- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Read a feed](#read-a-feed)
- [Server API](#server-api)
- [How CoinGecko API is used](#how-coingecko-api-is-used)
- [How Solana is used](#how-solana-is-used)
- [Architecture](#architecture)
- [Security and trust](#security-and-trust)
- [Run it locally](#run-it-locally)
- [Deploy](#deploy)
- [Extend it](#extend-it)
- [Repository layout](#repository-layout)
- [Limitations](#limitations)
- [Credits and licence](#credits-and-licence)

## Why this exists

Oracle networks on Solana list a few hundred assets. A token that launched last month and trades in one or two pools has no feed, so a lender, a vault or a perps market can't accept it without trusting a price nobody checks. CoinGecko already tracks these tokens from their pools, with the pool's reserve and volume. Tailfeed carries that number on chain with what a program needs to decide whether to trust it: how old it is, how deep the pool is, and how far the price could move on a modest trade.

## What it does

|                 |                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Feeds           | One account per token mint: price, exponent, band, pool reserve, 24 h volume, last trade time, CoinGecko read time, post time and slot, update count, decimals.                                        |
| Signed posts    | A post carries a quote signed by the publisher key and checked by Solana's Ed25519 program in the same transaction. Anyone can send it and pay the fee.                                                |
| Guards on chain | Refuses a quote older than 60 s, from the future, replayed, older than the last one, for another mint or program, or signed by another key. Refuses a move over 30% within 5 minutes of the last post. |
| Band            | Half-width = 25 bps + the move a $1,000 trade would cause in the pool, about 2 × $1,000 ÷ reserve. A $1M pool gets about 0.45%; a $20K pool about 10%.                                                 |
| Reader          | A Rust helper and a TypeScript check return the low, mid and high price, or why the feed shouldn't be used, under the reader's own limits.                                                             |
| Demo lender     | Tailvault values collateral at the low edge, lends up to 40% of that, and refuses stale (over 120 s), thin (under $25K reserve) or wide (over 15%) feeds.                                              |
| Keeper          | Picks long-tail tokens from CoinGecko's trending Solana pools, plus a few thin ones from new pools, and posts when the price moves 0.5% or every 90 s. Holds back a jump the program would refuse.     |
| Web page        | Live feed table, one chart per token with the band and limits, "Pull a fresh price", a borrow check against the demo lender, counts, and a page for builders.                                          |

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
    S->>S: build the 117-byte quote and sign it
    S->>ED: transaction: signature check
    S->>TF: same transaction: post_update
    TF->>TF: read the check from the instructions sysvar, apply guards, write the feed
    P->>TF: read the feed account
    P->>P: check age, reserve and band under its own policy
```

The publisher key only signs. It never holds SOL and never sends a transaction, so a builder can ask the server for a signed quote and put it in their own transaction, right before the instruction that reads the price. The program checks that the Ed25519 instruction sits directly before the post, has exactly one signature, and that its offsets point at the quote inside that same instruction, so a signature over other bytes can't be passed off.

## Read a feed

Rust (Anchor), with the reader in `programs/tailfeed`:

```rust
let policy = Policy { max_age_secs: 120, min_reserve_usd: 25_000, max_band_bps: 1_500 };
let view = reader::check(&ctx.accounts.feed, now, &policy)
    .map_err(|_| error!(MyError::PriceNotUsable))?;
let value_cents = view.value_cents(amount, view.low_e18).ok_or(error!(MyError::Overflow))?;
```

Check that the feed account is owned by Tailfeed, sits at the address for its mint, and that `feed.decimals` matches the mint. The builders page on the site has the full accounts struct.

TypeScript, with `@tailfeed/sdk` from `packages/sdk`:

```ts
const info = await conn.getAccountInfo(feedPda(new PublicKey(MINT)));
const verdict = check(decodeFeed(info.data), Math.floor(Date.now() / 1000), {
  maxAgeSecs: 120,
  minReserveUsd: 25_000,
  maxBandBps: 1_500,
});
```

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

Pulls and quotes are rate limited per address, per minute and per hour, and share one CoinGecko read per token for a few seconds. See `apps/server/.env.example`.

## How CoinGecko API is used

- **Prices:** `GET /onchain/simple/networks/solana/token_price/{addresses}` with reserve, 24 h volume and market cap. The price, reserve and volume go into every signed quote; the reserve sets the band.
- **Token choice:** `GET /onchain/networks/solana/trending_pools` picks the long-tail tokens, inside a reserve range, skipping majors and stablecoins. `GET /onchain/networks/solana/new_pools` adds a few thin ones under the demo lender's floor, so the refusal shows on real data.
- **Token details:** pool responses and `GET /onchain/networks/solana/tokens/multi/{addresses}` give the symbol, name and decimals. A token without decimals is skipped, because the decimals are signed with the price.
- The key stays in the server's environment and is sent only in the `x-cg-pro-api-key` header. Every screen with prices says "Data by CoinGecko API".

## How Solana is used

- Two Anchor programs: Tailfeed stores feeds and enforces the guards; Tailvault is a sample lender that reads a feed in its own instruction.
- The Ed25519 program verifies the publisher's signature, and Tailfeed reads that check through the instructions sysvar in the same transaction.
- One feed account per mint at a program address derived from the mint, so a reader can find it without a registry.
- Setup only accepts the program's upgrade authority, so nobody can take over the config between deploy and setup.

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
- `apps/server`: CoinGecko client, token picking, keeper, signer, relayer and the HTTP API; also serves the web page.
- `apps/web`: the page, plain TypeScript with no framework.

## Security and trust

- The server holds three keys from files outside the repository: the publisher (signs quotes, no SOL), the relayer (pays devnet fees for visitors' pulls) and the admin (deploys and sets up). It never asks a visitor for a wallet or a key.
- You trust the publisher key and CoinGecko's data. A reading program chooses its own age, reserve and band limits.
- The [internal audit](audit.md) lists what was attacked, the 7 findings and their fixes, and the risks that remain.

## Run it locally

Needs Node 22, pnpm 10, Rust 1.89 and the Agave 3.1.8 Solana tools (for `solana-test-validator` and the build tools). The Anchor CLI comes from the workspace.

```bash
pnpm install
```

```bash
pnpm programs:build
```

```bash
pnpm check
```

To see the page with made-up tokens on a local validator, with no CoinGecko key and no network:

```bash
pnpm build && pnpm --filter @tailfeed/server local-demo
```

It serves the page on http://127.0.0.1:8787. The demo tokens are named TESTA to TESTF; one is thin, one jumps and cools down, one goes stale.

To run against CoinGecko and devnet, copy `apps/server/.env.example` to a file outside the repository, fill it in, and start the server with it:

```bash
set -a && . /path/to/tailfeed.env && set +a && pnpm --filter @tailfeed/server start
```

## Deploy

See [deploy/README.md](deploy/README.md): devnet program deploy and setup, then the server behind Caddy under systemd.

## Extend it

- **Read a feed in your program:** copy the reader call above and set your own policy.
- **Track another token:** list mints in `TOKENS`, or widen `PICK_COUNT` and the reserve range.
- **Another price source:** produce the same 117-byte quote (see `packages/sdk/src/quote.ts`) and sign it with the publisher key.

## Repository layout

```
programs/tailfeed     feed program, reader, tests (LiteSVM)
programs/tailvault    demo lender and its tests
packages/sdk          TypeScript SDK and shared test vectors
apps/server           keeper, signer, relayer, API, local demo
apps/web              web page
deploy                server deploy kit
audit.md              internal audit
```

## Limitations

- Devnet only. Not audited by a third party.
- One publisher key. If it leaks, feeds can carry false prices until the admin sets a new publisher.
- Prices come from CoinGecko's pool data. Someone who moves a thin pool moves the price; the band, the step limit and the cooldown slow this, but after the cooldown a new step is allowed.
- A caller can request several quotes within the 60 s age limit and post the one they prefer.
- Visitors' pulls and quotes stop at hourly caps, so a flood can make them wait until the next hour. The keeper keeps posting.
- Tailvault only checks a borrow. It holds no funds and makes no loans.

## Credits and licence

- Prices and pool data: [CoinGecko API](https://www.coingecko.com/en/api).
- Fonts: Barlow and Barlow Semi Condensed by Jeremy Tribby, SIL Open Font License 1.1, through Fontsource.
- Libraries: Anchor, @solana/web3.js, Vite, vitest, happy-dom, LiteSVM, ed25519-dalek, Biome.
- Code: [MIT](LICENSE).
