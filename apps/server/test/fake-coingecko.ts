import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A local stand-in for the CoinGecko onchain endpoints Tailfeed uses, shaped like the real answers. */
export interface FakeToken {
  price: string;
  reserve: string;
  volume: string;
  symbol: string;
  /** Left out to act like a token CoinGecko has no decimals for. */
  decimals?: number;
  poolReserve: string;
  /** Token info answers; left out, CoinGecko says nothing about them. */
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  isHoneypot?: boolean | string | null;
  /** Makes the token info endpoint fail for this token. */
  infoFails?: boolean;
}

export class FakeCoinGecko {
  tokens = new Map<string, FakeToken>();
  calls: string[] = [];
  private server: Server | null = null;
  base = "";

  constructor(readonly key = "test-key") {}

  async start() {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      this.calls.push(url.pathname);
      if (req.headers["x-cg-pro-api-key"] !== this.key) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid key" }));
      }
      const price = /^\/api\/v3\/onchain\/simple\/networks\/solana\/token_price\/([^/]+)$/.exec(url.pathname);
      if (price?.[1]) {
        const mints = decodeURIComponent(price[1]).split(",");
        const attrs: Record<string, Record<string, string>> = {
          token_prices: {},
          market_cap_usd: {},
          h24_volume_usd: {},
          total_reserve_in_usd: {},
        };
        for (const m of mints) {
          const t = this.tokens.get(m);
          if (!t) continue;
          (attrs.token_prices as Record<string, string>)[m] = t.price;
          (attrs.h24_volume_usd as Record<string, string>)[m] = t.volume;
          (attrs.total_reserve_in_usd as Record<string, string>)[m] = t.reserve;
        }
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: { id: "x", type: "simple_token_price", attributes: attrs } }));
      }
      const info = /^\/api\/v3\/onchain\/networks\/solana\/tokens\/([^/]+)\/info$/.exec(url.pathname);
      if (info?.[1]) {
        const t = this.tokens.get(decodeURIComponent(info[1]));
        if (!t || t.infoFails) {
          res.writeHead(t ? 500 : 404, { "content-type": "application/json" });
          return res.end(JSON.stringify({ error: "not available" }));
        }
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            data: {
              id: `solana_${info[1]}`,
              type: "token",
              attributes: {
                address: info[1],
                mint_authority: t.mintAuthority ?? null,
                freeze_authority: t.freezeAuthority ?? null,
                is_honeypot: t.isHoneypot ?? "unknown",
              },
            },
          }),
        );
      }
      const multi = /^\/api\/v3\/onchain\/networks\/solana\/tokens\/multi\/([^/]+)$/.exec(url.pathname);
      if (multi?.[1]) {
        const mints = decodeURIComponent(multi[1]).split(",");
        const data = mints.flatMap((m) => {
          const t = this.tokens.get(m);
          if (!t) return [];
          return [
            {
              id: `solana_${m}`,
              type: "token",
              attributes: {
                address: m,
                name: t.symbol,
                symbol: t.symbol,
                decimals: t.decimals,
                image_url: null,
              },
            },
          ];
        });
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data }));
      }
      if (
        url.pathname === "/api/v3/onchain/networks/solana/trending_pools" ||
        url.pathname === "/api/v3/onchain/networks/solana/new_pools"
      ) {
        const page = Number(url.searchParams.get("page") ?? "1");
        const entries = page === 1 ? [...this.tokens.entries()] : [];
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            data: entries.map(([mint, t], i) => ({
              id: `solana_pool${i}`,
              type: "pool",
              attributes: { name: `${t.symbol} / SOL`, reserve_in_usd: t.poolReserve },
              relationships: { base_token: { data: { id: `solana_${mint}`, type: "token" } } },
            })),
            included: entries.map(([mint, t]) => ({
              id: `solana_${mint}`,
              type: "token",
              attributes: {
                address: mint,
                name: t.symbol,
                symbol: t.symbol,
                decimals: t.decimals,
                image_url: null,
              },
            })),
          }),
        );
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => this.server?.listen(0, "127.0.0.1", r));
    const { port } = this.server.address() as AddressInfo;
    this.base = `http://127.0.0.1:${port}/api/v3`;
  }

  async stop() {
    await new Promise<void>((r) => this.server?.close(() => r()));
  }
}
