# Bandline internal audit

An attacker-minded internal audit of the Bandline and Bandline Vault programs, the TypeScript SDK, the server and the web page, done by the team that built them on 13 December 2026. Every attack was run locally: against the programs in LiteSVM, and against the server and both programs on a local solana-test-validator. Each finding below was shown with a working exploit before it was fixed, then attacked again after the fix. This is not a third-party audit, and Bandline runs on devnet only.

## Facts

|                   |                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| Date              | 13 December 2026                                                                                   |
| Commit audited    | 19699d0 (start), f35a47e (after fixes), second pass on the exit value, average and token checks    |
| Deployed          | nothing at audit time; devnet only when deployed                                                   |
| Toolchain         | Anchor 1.2.2, Agave 3.1.8, Rust 1.89.0, Node with Vite 8 and vitest                                |
| Tests after fixes | 58 program (security, average and vault tests included), 20 SDK, 18 web, 44 server (9 abuse tests) |

## Summary

| Area                        | Attacks tried                                                                                                                                                                                                                                 | Result                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Bandline program            | forged, replayed, older, stale and future quotes; wrong key, program or mint; extra signatures; offsets pointing elsewhere; signature check missing or not directly before; malformed message; big jumps; zero price; setup and admin changes | 2 findings, fixed (F-1, F-6)                           |
| Moving average              | many quick posts, a jump after a quiet spell, huge prices                                                                                                                                                                                     | 1 finding, fixed (F-8)                                 |
| Bandline Vault demo         | chosen borrow arguments, stale and thin feeds                                                                                                                                                                                                 | 1 finding, fixed (F-2)                                 |
| Token checks and exit value | undefined and contradictory flags, unsigned flags, overflow on huge positions, split and concentrated pools                                                                                                                                   | nothing found; limits stated below                     |
| Server API                  | pull and quote floods, feed list floods, forwarded address spoofing, bad input                                                                                                                                                                | 3 findings, fixed (F-3, F-4, F-5)                      |
| Static files                | encoded path traversal, bad percent encoding, NUL                                                                                                                                                                                             | 1 finding, fixed (F-7)                                 |
| Web page                    | script in token names from CoinGecko                                                                                                                                                                                                          | nothing found: text nodes only, CSP default-src 'self' |
| Secrets                     | working tree, every commit, the web build                                                                                                                                                                                                     | nothing found                                          |

8 findings: 4 Medium, 4 Low. All 8 are fixed. None is open. The worst case before the fixes: whoever called setup first after deploy could choose the publisher key and post any price (F-1), and a borrower could get a loan far above the collateral's value from the demo vault (F-2).

## Threat model

Promises:

1. Only a quote signed by the configured publisher, for this program and this mint, is stored.
2. A quote can't be replayed, posted out of order, posted when stale or posted from the future.
3. A price can't move more than the step limit inside the cooldown.
4. The band widens as the pool's reserve gets thin, and the reader refuses stale, thin or too-wide prices.
5. Only the deployer sets up Bandline, and only the admin changes its guards.
6. The demo vault values collateral correctly and lends at most 40% of its value at the low edge.
7. Visitors can't spend the relayer's SOL or the CoinGecko credits faster than the published limits.
8. Anyone can read the feeds, and the server holds no user keys.

Attackers assumed: anyone with the repository and the page; anyone sending their own transactions to the programs; someone watching devnet for the deploy; someone moving a long-tail token's pools on CoinGecko; a borrower choosing the vault's arguments.

## Programs

Tried and refused, each with a test in `programs/tailfeed/tests/post_update.rs`: a forged signature, a quote from another key, for another program, for another mint, replayed, older than the last one, stale, from the future, a malformed message, two signatures in one check, offsets pointing at other data, a signature check that is missing or not directly before the post, a jump past the step limit inside the cooldown, a zero price, bad guard settings, a config change by someone other than the admin.

Found: setup could be called by anyone first (F-1), and a price that rounds to zero at 18 decimals was stored (F-6). In the demo vault, the collateral's decimals came from the caller (F-2). Regression tests are in `programs/tailfeed/tests/security.rs` and `programs/tailvault/tests/check_borrow.rs`.

The Rust and TypeScript quote encoders are checked against shared vectors made by an independent Python encoder.

## Server

Found: pulls and quotes could spend the relayer's SOL and the CoinGecko credits (F-3), the feed list and borrow checks could flood the RPC (F-4), and a made-up forwarded address bypassed per-address limits behind the proxy (F-5). Regression tests are in `apps/server/test/abuse.test.ts`; static file tests in `apps/server/test/static.test.ts`.

## Findings

| ID  | Severity | Title                                                        | What was wrong and the impact                                                                                                               | How it was exploited                                                                  | Fix and commit                                                                                                                                                  | Regression test                                                                                                                            | Re-verified                                                                                        |
| --- | -------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| F-1 | Medium   | Anyone could set up Bandline first                           | Setup had no caller check; the first caller after deploy became admin and chose the publisher                                               | An outsider ran setup with its own publisher, then posted its own price               | Setup requires the program's upgrade authority, read from its ProgramData account; the setup script checks it too. 902c788                                      | only_the_upgrade_authority_can_initialize, a_fake_program_data_account_does_not_pass, an_immutable_program_cannot_be_initialized_by_anyone | Fake ProgramData and an immutable program refused; local validator runs use the upgradeable loader |
| F-2 | Medium   | The vault trusted the caller's decimals                      | A borrower could pass decimals 0 and borrow far more than the collateral was worth; the server also used 0 when CoinGecko had none          | 100,000 tokens worth about $4,127 passed a $1,000,000 borrow check                    | Decimals are signed in the quote (117 bytes), kept in the feed, at most 18 and unchangeable; the vault uses them; the server skips tokens without them. 02a73a0 | values_collateral_with_the_signed_decimals, keeps_the_first_signed_decimals, refuses_more_than_eighteen_decimals, server decimals tests    | A change of decimals and decimals over 18 refused                                                  |
| F-3 | Medium   | Visitors could spend the relayer's SOL and CoinGecko credits | Pulls and quotes were limited only per minute: up to 60 transactions a minute, about 0.86 SOL a day in fees                                 | 20 pulls for one token from 20 addresses sent 20 transactions                         | One shared transaction per burst, a 20 s gap after a post, an hourly cap on posts, a shared CoinGecko read and an hourly read budget. cc9a51d                   | abuse.test.ts (7 tests)                                                                                                                    | One transaction and one read per burst; caps answer 429                                            |
| F-4 | Low      | The feed list and borrow checks could flood the RPC          | Each feed list request read every feed account                                                                                              | 50 requests made 50 RPC reads                                                         | Requests within 2 s share one read; borrow checks capped at 120 a minute. dfa39c0                                                                               | serves a burst of feed list requests from one chain read                                                                                   | 50 requests, one read                                                                              |
| F-5 | Low      | A made-up forwarded address got a new allowance              | Behind the proxy the first X-Forwarded-For entry was used, which the client writes                                                          | 8 requests with different first entries all passed a limit of 4                       | Use the last entry, added by the one proxy. 4aa62e0                                                                                                             | does not give a new allowance to a made-up forwarded address                                                                               | Limit holds                                                                                        |
| F-6 | Low      | A price that rounds to zero was stored                       | A tiny price with a large negative exponent was stored as 0                                                                                 | Price 5 with exponent -30 was accepted                                                | The scaled price must be above 0. ac242c3                                                                                                                       | refuses_price_that_scales_to_zero                                                                                                          | Refused                                                                                            |
| F-7 | Low      | Static paths could leave the build folder                    | An encoded ../ reached a sibling folder with the same name prefix; bad encoding gave an error page                                          | /..%2fdist-old%2fsecret.txt was served                                                | Decode safely, refuse NUL, require the path to sit inside the build folder. db3bd48                                                                             | refuses paths that leave the build folder or are badly encoded                                                                             | Refused with 400                                                                                   |
| F-8 | Medium   | After a quiet spell the average let a jump through           | The jump guard lapses after the cooldown, and one post moved the average by the whole time since the last post, restarting after five hours | A tenfold price two hours, and six hours, after the last post passed the borrow check | One post counts as 300 s at most (about 14% of the way); no restart                                                                                             | refuses_a_jump_after_the_feed_went_quiet, a_post_after_a_quiet_spell_counts_as_five_minutes, many_quick_posts_never_outrun_the_average     | Refused with PriceMovingFast                                                                       |

## Accepted risks and leads

- The publisher key signs every price and the token's decimals, and the admin key changes the guards. Each is a single key. Losing either means a redeploy.
- Someone moving a long-tail token's pools moves its CoinGecko price. The step limit, the cooldown, the band (wider on thin reserves) and the vault's 20% limit from the 30-minute average slow this down; they don't stop a push that is held for long enough, and holding one costs the attacker what arbitrage takes from them.
- Token checks come from CoinGecko and are signed by the same publisher key as the price. Unknown answers lend by design; a stricter reader refuses the unknown bits too.
- The exit value assumes one constant-product pool holding the reported reserve. Several pools make it cautious; concentrated liquidity can make it generous for very large sales.
- A caller can ask for several quotes within the 60 s age limit and post the one they like. This is true of any pull oracle; the band and the step limit bound what it gains.
- Someone with many addresses can use up the hourly pull and read caps, so visitors wait until the next hour. The keeper keeps posting, so feeds stay current.

## Not tested, and trusted

- Nothing deployed was attacked: there was no devnet or live server at audit time.
- Trusted: Solana's Ed25519 program and runtime, CoinGecko's data, the RPC provider, Caddy in front of the server.
- Not tested: the deploy host itself (systemd, Caddy settings, the machine).

## Changes after the audit

Added on 14 December, after the audit and not attacked by it in the same depth:

- `POST /api/pull-and-borrow` posts a fresh price and runs Bandline Vault's check in one transaction. It is limited like a pull (per address, per minute, per hour, one post per token per 20 s) and like a borrow check, and simulates the whole transaction first, so a refused borrow sends nothing and spends no fee. An end-to-end test checks the three instructions land in order and that a refused borrow leaves the feed untouched.
- The counts are saved to the data folder; a damaged file starts from zero.
- `apps/server/scripts/research.ts` reads CoinGecko with the key from the environment and writes only market data.

## How to re-run

```
pnpm install
pnpm programs:build
pnpm check
```

`pnpm check` runs the format and lint checks, the type checks, every program, SDK, web and server test (including the security and abuse tests above) and the web build. The end-to-end server tests need `solana-test-validator` on the PATH.
