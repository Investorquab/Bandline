# What we measured

Real CoinGecko data for the 27 tokens Bandline tracks on devnet, replayed through Bandline's own rules. Read on 14 December 2026 at 12:03 UTC with 55 CoinGecko API calls. Raw results: [`2026-12-14.json`](2026-12-14.json). Script: [`apps/server/scripts/research.ts`](../../apps/server/scripts/research.ts).

## 1. Long-tail prices jump faster than any lender should follow

19,444 five-minute candles from each token's deepest pool (up to 1,000 per token, between 1 and 14 December 2026).

|                                                                                            |                            |
| ------------------------------------------------------------------------------------------ | -------------------------- |
| 5-minute rises over 30%                                                                    | 77, in 14 of the 27 tokens |
| 5-minute falls over 30%                                                                    | 12                         |
| Biggest 5-minute rise                                                                      | BROK, 3.13 times           |
| Median rise on those 77 candles                                                            | 1.42 times                 |
| Rises where Bandline Vault refused to lend (price more than 20% off its 30-minute average) | **72 of 77**               |
| Median rise of Bandline's cautious price on the 5 where it still lent                      | 1.13 times                 |

A lender reading the raw price would have revalued collateral by 1.42 times on a typical jump, and by 3.13 times on the biggest. Bandline Vault refused 72 of those 77 moments outright and, on the other 5, valued the collateral at a price that had risen a median 13%.

In one of the five (BROK), the cautious price fell while the spot price rose 65%: the band and the average still held the earlier, lower level.

## 2. A market cap is not what a position sells for

From CoinGecko's total reserve for each token, using the same constant-product model as the program:

| Token   | Market cap   | Could be sold before the price falls 5% | A $100,000 position sells for |
| ------- | ------------ | --------------------------------------- | ----------------------------- |
| SI      | $13,706,750  | $4,535                                  | $63,580                       |
| USELESS | $81,230,472  | $27,425                                 | $91,347                       |
| ETCHY   | $6,716,310   | $2,383                                  | $47,844                       |
| TWO     | $2,854,186   | $1,044                                  | $28,676                       |
| CLAUDIA | $11,719,497  | $4,595                                  | $63,882                       |
| BCAT    | not reported | $306                                    | $10,538                       |

SI is valued at $13.7 million, and $4,535 of selling moves it 5%. A lender that values a $100,000 position at $100,000 is lending against $36,420 that isn't there.

## 3. These tokens can't get an oracle feed today

Pyth's Price Feed Council says it "typically seeks assets with" "daily trading volume of 3-5 million USD over the past 30 days" and "support from at least 3 trading venues ... each with a minimum of 3 distinct liquidity pools" ([Pyth DAO forum, 27 Aug 2024](https://forum.pyth.network/t/establish-a-process-for-new-price-feeds/1715)). One project offered "a one-time cost of 25,000 USDC" to have its feed listed ([Pyth DAO forum, Aug 2025](https://forum.pyth.network/t/price-feed-request-icon-sodax-protocol-icx-soda/2188)).

Of the 27 tokens, 5 traded $3 million or more in the 24 hours before 11:34 UTC on 14 December (one day, not the 30-day average Pyth asks for); the median was $879,538. 6 have at most one pool holding $5,000 or more.

## How it was measured

- **Pools:** `GET /onchain/networks/solana/tokens/{mint}/pools`, first page. The deepest pool's 5-minute candles: `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&limit=1000&token={mint}`.
- **Market cap and reserve:** `GET /onchain/simple/networks/solana/token_price/{mints}` with `include_market_cap` and `include_total_reserve_in_usd`.
- **Replay:** each candle's close as one post. The 30-minute average moves with the program's own step (`emaStep` in `@tailfeed/sdk`, one post counting as 5 minutes at most). The vault refuses when the price is more than 20% from the average; otherwise it values at the lower of the band's low edge and the average's, with the band from today's reserve.
- **Sellable before a 5% fall:** for a constant-product pool, `(1/sqrt(0.95) - 1)` of one side, about 1.3% of the reserve. **$100,000 position:** the program's exit value, `v × d ÷ (d + v)` with `d` half the reserve.

## Limits of this study

- One pool's candles per token, and today's reserve for the whole window, not the reserve at each candle.
- Candles stand in for posts every five minutes. The live keeper posts more often, which moves the average in smaller steps but to the same place.
- The program's 30% step limit only applies inside its 5-minute cooldown, so at five-minute spacing it doesn't trigger here; the refusals above come from the vault's limit on the gap from the average.
- The constant-product model is exact for constant-product pools, also when several sit side by side; concentrated-liquidity pools can be shallower far from the price.
- CoinGecko reported no market cap for 11 of the 27 tokens.
