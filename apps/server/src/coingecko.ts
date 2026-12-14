import { RISK } from "@tailfeed/sdk";

/**
 * The CoinGecko onchain endpoints Bandline uses:
 * - simple token price, for the numbers that get signed;
 * - token info, for the mint and freeze authority and honeypot checks that
 *   get signed with the price as risk flags;
 * - trending and new pools on Solana, to pick long-tail tokens worth showing.
 * Values arrive as decimal strings and stay strings until the SDK turns
 * them into integers.
 */

export interface TokenSnapshot {
  mint: string;
  price: string;
  reserveUsd: string | null;
  volume24hUsd: string | null;
  marketCapUsd: string | null;
  lastTradeTs: number | null;
}

/** What CoinGecko's token info says about a token's authorities and sellability. */
export interface TokenRiskInfo {
  /** "no" when there is none; null when CoinGecko doesn't say. */
  mintAuthority: string | null;
  freezeAuthority: string | null;
  /** true, false, or null when CoinGecko doesn't know. */
  isHoneypot: boolean | null;
}

export interface PoolToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
  poolReserveUsd: number;
  poolName: string;
}

export interface CoinGeckoClient {
  tokenPrices(mints: string[]): Promise<Map<string, TokenSnapshot>>;
  trendingTokens(pages: number): Promise<PoolToken[]>;
  /** Base tokens of the newest Solana pools: where thin liquidity is easy to find. */
  newTokens(pages: number): Promise<PoolToken[]>;
  /** Mint and freeze authority and honeypot checks for one token. */
  tokenRisk(mint: string): Promise<TokenRiskInfo>;
  /** Name, symbol and decimals for tokens named in the config. */
  tokenInfo(
    mints: string[],
  ): Promise<Map<string, { symbol: string; name: string; decimals: number; imageUrl: string | null }>>;
}

export class CoinGeckoError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type FetchFn = typeof fetch;

export function coinGecko(
  base: string,
  header: string,
  key: string,
  fetchFn: FetchFn = fetch,
): CoinGeckoClient {
  async function get(path: string): Promise<unknown> {
    const res = await fetchFn(`${base}${path}`, {
      headers: { [header]: key, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // Never include the request headers or the key in what we report.
      throw new CoinGeckoError(`CoinGecko answered ${res.status} for ${path.split("?")[0]}`, res.status);
    }
    return res.json();
  }

  async function poolTokens(path: string, pages: number): Promise<PoolToken[]> {
    const tokens: PoolToken[] = [];
    for (let page = 1; page <= pages; page++) {
      const body = (await get(`${path}&page=${page}`)) as PoolsBody;
      const included = new Map((body.included ?? []).map((t) => [t.id, t]));
      for (const pool of body.data ?? []) {
        const baseId = pool.relationships?.base_token?.data?.id;
        if (!baseId) continue;
        const t = included.get(baseId);
        const mint = t?.attributes?.address ?? baseId.replace(/^solana_/, "");
        tokens.push({
          mint,
          symbol: t?.attributes?.symbol ?? "",
          name: t?.attributes?.name ?? "",
          // NaN when CoinGecko leaves it out, so the token is skipped, never valued at 0 decimals.
          decimals: Number(t?.attributes?.decimals ?? Number.NaN),
          imageUrl: t?.attributes?.image_url ?? null,
          poolReserveUsd: Number(pool.attributes?.reserve_in_usd ?? 0),
          poolName: pool.attributes?.name ?? "",
        });
      }
    }
    return tokens;
  }

  return {
    async tokenRisk(mint) {
      const body = (await get(`/onchain/networks/solana/tokens/${mint}/info`)) as {
        data?: {
          attributes?: {
            mint_authority?: string | null;
            freeze_authority?: string | null;
            is_honeypot?: boolean | string | null;
          };
        };
      };
      const a = body.data?.attributes ?? {};
      const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
      const hp = a.is_honeypot;
      const isHoneypot =
        hp === true || (typeof hp === "string" && hp.toLowerCase() === "yes")
          ? true
          : hp === false || (typeof hp === "string" && hp.toLowerCase() === "no")
            ? false
            : null;
      return {
        mintAuthority: text(a.mint_authority),
        freezeAuthority: text(a.freeze_authority),
        isHoneypot,
      };
    },

    async tokenInfo(mints) {
      const out = new Map<
        string,
        { symbol: string; name: string; decimals: number; imageUrl: string | null }
      >();
      for (let i = 0; i < mints.length; i += 30) {
        const batch = mints.slice(i, i + 30);
        const body = (await get(`/onchain/networks/solana/tokens/multi/${batch.join(",")}`)) as {
          data?: {
            attributes?: {
              address?: string;
              symbol?: string;
              name?: string;
              decimals?: number;
              image_url?: string | null;
            };
          }[];
        };
        for (const t of body.data ?? []) {
          const a = t.attributes;
          if (!a?.address) continue;
          out.set(a.address, {
            symbol: a.symbol ?? "",
            name: a.name ?? "",
            decimals: Number(a.decimals ?? Number.NaN),
            imageUrl: a.image_url ?? null,
          });
        }
      }
      return out;
    },

    async tokenPrices(mints) {
      const out = new Map<string, TokenSnapshot>();
      for (let i = 0; i < mints.length; i += 100) {
        const batch = mints.slice(i, i + 100);
        const body = (await get(
          `/onchain/simple/networks/solana/token_price/${batch.join(",")}` +
            "?include_total_reserve_in_usd=true&include_24hr_vol=true&include_market_cap=true",
        )) as { data?: { attributes?: Record<string, Record<string, string | number | null> | undefined> } };
        const a = body.data?.attributes ?? {};
        const pick = (field: string, mint: string) => {
          const m = a[field];
          if (!m) return null;
          // CoinGecko may echo addresses in another case on some networks; Solana mints are case-sensitive.
          const v = m[mint];
          return v === undefined || v === null ? null : String(v);
        };
        for (const mint of batch) {
          const price = pick("token_prices", mint);
          if (!price) continue;
          const lt = pick("last_trade_timestamp", mint);
          out.set(mint, {
            mint,
            price,
            reserveUsd: pick("total_reserve_in_usd", mint),
            volume24hUsd: pick("h24_volume_usd", mint),
            marketCapUsd: pick("market_cap_usd", mint),
            lastTradeTs: lt && /^\d+$/.test(lt) ? Number(lt) : null,
          });
        }
      }
      return out;
    },

    trendingTokens(pages) {
      return poolTokens("/onchain/networks/solana/trending_pools?include=base_token&duration=24h", pages);
    },

    newTokens(pages) {
      return poolTokens("/onchain/networks/solana/new_pools?include=base_token", pages);
    },
  };
}

interface PoolsBody {
  data?: {
    attributes?: { name?: string; reserve_in_usd?: string | null };
    relationships?: { base_token?: { data?: { id?: string } } };
  }[];
  included?: {
    id: string;
    attributes?: {
      address?: string;
      name?: string;
      symbol?: string;
      decimals?: number;
      image_url?: string | null;
    };
  }[];
}

/**
 * Turns token info into the signed risk flags. An authority counts as live
 * unless CoinGecko says "no"; a missing answer is recorded as unknown, never
 * as safe.
 */
export function riskFlagsFrom(info: TokenRiskInfo | null): number {
  if (!info) return RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN;
  const authority = (v: string | null, live: number, unknown: number) =>
    v === null ? unknown : v.toLowerCase() === "no" ? 0 : live;
  return (
    authority(info.mintAuthority, RISK.MINT_AUTHORITY, RISK.MINT_AUTHORITY_UNKNOWN) |
    authority(info.freezeAuthority, RISK.FREEZE_AUTHORITY, RISK.FREEZE_AUTHORITY_UNKNOWN) |
    (info.isHoneypot === null ? RISK.HONEYPOT_UNKNOWN : info.isHoneypot ? RISK.HONEYPOT : 0)
  );
}
