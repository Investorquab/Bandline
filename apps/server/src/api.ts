import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { PublicKey } from "@solana/web3.js";
import {
  check,
  describeRisk,
  type Feed,
  feedPda,
  postInstructions,
  TAILFEED_PROGRAM_ID,
  VAULT_POLICY,
} from "@tailfeed/sdk";
import type { Feeder } from "./feeder.js";
import { quoteFrom } from "./quoter.js";
import { RateLimit, SingleFlight } from "./ratelimit.js";

export interface ApiOptions {
  feeder: Feeder;
  trustProxy: boolean;
  webDist: string;
  pullsPerIpPerMin: number;
  pullsPerMin: number;
  /** Posts sent for visitors per hour, across everyone. */
  pullsPerHour?: number;
  cluster: string;
  keeper?: { intervalSecs: number; heartbeatSecs: number; moveBps: number; enabled: boolean };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'self'; img-src 'self' data: https://coin-images.coingecko.com https://assets.coingecko.com https://assets.geckoterminal.com; " +
    "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
};

/** JSON with bigints as strings and public keys as base58. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (typeof v === "bigint") return v.toString();
    if (v instanceof PublicKey) return v.toBase58();
    if (v instanceof Uint8Array) return Buffer.from(v).toString("base64");
    return v;
  });
}

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
    ...extra,
  });
  res.end(toJson(body));
}

async function readJson(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown> | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The visitor's address. Behind one reverse proxy (TRUST_PROXY=1) that is
 * the last X-Forwarded-For entry, the one the proxy added: everything
 * before it is whatever the client sent.
 */
function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers["x-forwarded-for"];
    const last = (Array.isArray(fwd) ? fwd.join(",") : fwd)?.split(",").pop()?.trim();
    if (last) return last;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function feedView(feed: Feed | null) {
  if (!feed) return null;
  return {
    price: feed.price,
    expo: feed.expo,
    bandBps: feed.bandBps,
    reserveUsdCents: feed.reserveUsdCents,
    volume24hUsdCents: feed.volume24hUsdCents,
    lastTradeTs: feed.lastTradeTs,
    observedTs: feed.observedTs,
    postedTs: feed.postedTs,
    postedSlot: feed.postedSlot,
    updates: feed.updates,
    decimals: feed.decimals,
    riskFlags: feed.riskFlags,
    risk: describeRisk(feed.riskFlags),
    emaE18: feed.emaE18,
  };
}

const U64_TEXT = /^\d{1,20}$/;

export function createApi(opts: ApiOptions) {
  const { feeder } = opts;
  const pulls = new RateLimit(opts.pullsPerIpPerMin, opts.pullsPerMin);
  const pullPosts = new RateLimit(Number.POSITIVE_INFINITY, opts.pullsPerHour ?? 300, undefined, 3_600_000);
  const quotes = new RateLimit(opts.pullsPerIpPerMin * 2, opts.pullsPerMin * 2);
  // Each borrow check is one RPC simulation; keep the total well under a public RPC's limits.
  const borrows = new RateLimit(30, 120);
  const webRoot = opts.webDist ? resolve(opts.webDist) : "";

  // The feed list reads every feed account. Requests in the same couple of
  // seconds share one read, so a flood of page loads is one RPC call.
  const feedsFlight = new SingleFlight<Awaited<ReturnType<typeof readFeedList>>>();
  let feedsCache: { at: number; body: Awaited<ReturnType<typeof readFeedList>> } | null = null;
  async function feeds() {
    const now = Date.now();
    if (feedsCache && now - feedsCache.at < 2_000) return feedsCache.body;
    return feedsFlight.run("all", async () => {
      const body = await readFeedList();
      feedsCache = { at: Date.now(), body };
      return body;
    });
  }

  async function readFeedList() {
    const mints = feeder.tokens.map((t) => new PublicKey(t.mint));
    const onchain = await feeder.chain.readFeeds(mints);
    const now = feeder.clock.nowSecs();
    const cfg = feeder.feedConfig;
    return {
      now,
      cluster: opts.cluster,
      program: feeder.chain.feedProgram,
      vaultProgram: feeder.chain.vaultProgram,
      publisher: feeder.publisher.publicKey,
      guards: cfg
        ? {
            maxQuoteAgeSecs: cfg.maxQuoteAgeSecs,
            maxMoveBps: cfg.maxMoveBps,
            moveCooldownSecs: cfg.moveCooldownSecs,
            bandBaseBps: cfg.bandBaseBps,
            bandRefTradeUsd: cfg.bandRefTradeUsd,
          }
        : null,
      vaultPolicy: VAULT_POLICY,
      keeper: opts.keeper ?? null,
      tokens: feeder.tokens.map((t) => {
        const feed = onchain.get(t.mint) ?? null;
        const verdict = feed
          ? check(feed, now, VAULT_POLICY)
          : { ok: false, refusal: { kind: "never_posted" } };
        const snap = feeder.latest.get(t.mint) ?? null;
        return {
          ...t,
          feedAddress: feedPda(new PublicKey(t.mint), feeder.chain.feedProgram),
          feed: feedView(feed),
          vault: verdict,
          coingecko: snap
            ? {
                price: snap.price,
                reserveUsd: snap.reserveUsd,
                volume24hUsd: snap.volume24hUsd,
                readAt: snap.readAt,
              }
            : null,
          status: feeder.statusOf(t.mint),
        };
      }),
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;
    const ip = clientIp(req, opts.trustProxy);

    if (path === "/api/health") return send(res, 200, { ok: true });

    if (path === "/api/feeds" && req.method === "GET") return send(res, 200, await feeds());

    if (path === "/api/stats" && req.method === "GET") {
      return send(res, 200, {
        ...feeder.stats,
        now: feeder.clock.nowSecs(),
        tracked: feeder.tokens.length,
        landedSecs: feeder.history.landed(),
      });
    }

    if (path === "/api/history" && req.method === "GET") {
      const mint = url.searchParams.get("mint") ?? "";
      if (!feeder.tracked(mint)) return send(res, 404, { error: "Bandline doesn't track that token" });
      return send(res, 200, { mint, now: feeder.clock.nowSecs(), records: feeder.history.of(mint) });
    }

    if (path === "/api/quote" && req.method === "GET") {
      const mint = url.searchParams.get("mint") ?? "";
      const token = feeder.tracked(mint);
      if (!token) return send(res, 404, { error: "Bandline doesn't track that token" });
      const wait = quotes.take(ip);
      if (wait)
        return send(
          res,
          429,
          { error: "Too many requests", retryAfterSecs: wait },
          { "retry-after": `${wait}` },
        );
      const fresh = await feeder.priceFor(mint);
      if (fresh.kind === "busy") {
        return send(res, 503, { error: "CoinGecko reads are at their hourly limit", retryAfterSecs: 300 });
      }
      if (fresh.kind === "none")
        return send(res, 502, { error: "CoinGecko returned no price for that token" });
      const q = quoteFrom(
        fresh.snap,
        new PublicKey(mint),
        token.decimals,
        feeder.chain.feedProgram ?? TAILFEED_PROGRAM_ID,
        fresh.snap.readAt,
        feeder.publisher,
        await feeder.riskFor(mint),
      );
      if (!q.ok) return send(res, 502, { error: q.reason });
      const ixs = postInstructions(q.signed, feeder.chain.feedProgram).map((ix) => ({
        programId: ix.programId,
        keys: ix.keys.map((k) => ({ pubkey: k.pubkey, isSigner: k.isSigner, isWritable: k.isWritable })),
        data: ix.data.toString("base64"),
      }));
      return send(res, 200, {
        quote: q.signed.quote,
        message: Buffer.from(q.signed.message).toString("hex"),
        signature: Buffer.from(q.signed.signature).toString("hex"),
        publisher: new PublicKey(q.signed.publisher),
        instructions: ixs,
        note: "Send both instructions, in this order, in one transaction within the quote age limit.",
      });
    }

    if (path === "/api/pull" && req.method === "POST") {
      const body = await readJson(req);
      const mint = typeof body?.mint === "string" ? body.mint : "";
      if (!feeder.tracked(mint)) return send(res, 404, { error: "Bandline doesn't track that token" });
      const wait = pulls.take(ip) || pullPosts.full();
      if (wait)
        return send(
          res,
          429,
          { error: "Too many pulls", retryAfterSecs: wait },
          { "retry-after": `${wait}` },
        );
      const outcome = await feeder.pull(mint);
      if (outcome.kind === "posted") {
        pullPosts.take("all");
        feedsCache = null;
      }
      const after = (await feeder.chain.readFeeds([new PublicKey(mint)])).get(mint) ?? null;
      return send(res, outcome.kind === "posted" ? 200 : 409, { outcome, feed: feedView(after) });
    }

    if (path === "/api/pull-and-borrow" && req.method === "POST") {
      // A fresh price and the demo vault's check in one transaction, like a real
      // lender would use Bandline: the price is verified, stored and read together.
      const body = await readJson(req);
      const mint = typeof body?.mint === "string" ? body.mint : "";
      if (!feeder.tracked(mint)) return send(res, 404, { error: "Bandline doesn't track that token" });
      const amount = String(body?.collateralAmount ?? "");
      const borrow = String(body?.borrowUsdCents ?? "");
      if (!U64_TEXT.test(amount) || !U64_TEXT.test(borrow)) {
        return send(res, 400, { error: "collateralAmount and borrowUsdCents must be whole numbers" });
      }
      const a = BigInt(amount);
      const b = BigInt(borrow);
      if (a >= 1n << 64n || b >= 1n << 64n) return send(res, 400, { error: "Number too large" });
      const wait = pulls.take(ip) || pullPosts.full() || borrows.take(ip);
      if (wait)
        return send(
          res,
          429,
          { error: "Too many pulls", retryAfterSecs: wait },
          { "retry-after": `${wait}` },
        );
      const outcome = await feeder.pullAndBorrow(mint, a, b);
      if (outcome.kind === "posted") {
        pullPosts.take("all");
        feedsCache = null;
        feeder.stats.borrowChecks.allowed += 1;
      } else if (outcome.kind === "vault_refused") {
        feeder.stats.borrowChecks.refused += 1;
        feeder.stats.bump(feeder.stats.borrowRefusals, outcome.reason);
      }
      const after = (await feeder.chain.readFeeds([new PublicKey(mint)])).get(mint) ?? null;
      return send(res, outcome.kind === "posted" ? 200 : 409, { outcome, feed: feedView(after) });
    }

    if (path === "/api/check-borrow" && req.method === "POST") {
      const body = await readJson(req);
      const mint = typeof body?.mint === "string" ? body.mint : "";
      const token = feeder.tracked(mint);
      if (!token) return send(res, 404, { error: "Bandline doesn't track that token" });
      const amount = String(body?.collateralAmount ?? "");
      const borrow = String(body?.borrowUsdCents ?? "");
      if (!U64_TEXT.test(amount) || !U64_TEXT.test(borrow)) {
        return send(res, 400, { error: "collateralAmount and borrowUsdCents must be whole numbers" });
      }
      const a = BigInt(amount);
      const b = BigInt(borrow);
      if (a >= 1n << 64n || b >= 1n << 64n) return send(res, 400, { error: "Number too large" });
      const wait = borrows.take(ip);
      if (wait)
        return send(
          res,
          429,
          { error: "Too many checks", retryAfterSecs: wait },
          { "retry-after": `${wait}` },
        );
      const result = await feeder.chain.simulateBorrow(new PublicKey(mint), a, b);
      if (result.allowed) feeder.stats.borrowChecks.allowed += 1;
      else {
        feeder.stats.borrowChecks.refused += 1;
        feeder.stats.bump(feeder.stats.borrowRefusals, result.reason);
      }
      return send(res, 200, result);
    }

    if (path.startsWith("/api/")) return send(res, 404, { error: "Not found" });

    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });
    return serveStatic(path, res);
  }

  function serveStatic(path: string, res: ServerResponse) {
    if (!webRoot || !existsSync(webRoot)) return send(res, 404, { error: "No web build here" });
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return send(res, 400, { error: "Bad path" });
    }
    if (decoded.includes("\0")) return send(res, 400, { error: "Bad path" });
    let file = normalize(join(webRoot, decoded));
    // A sibling folder such as dist-old also starts with webRoot, so check the separator too.
    if (file !== webRoot && !file.startsWith(webRoot + sep)) return send(res, 400, { error: "Bad path" });
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(webRoot, "index.html");
    if (!existsSync(file)) return send(res, 404, { error: "Not found" });
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    const immutable = file.startsWith(join(webRoot, "assets") + sep);
    res.writeHead(200, {
      "content-type": type,
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      ...SECURITY_HEADERS,
    });
    createReadStream(file).pipe(res);
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error("request failed:", e instanceof Error ? e.message : e);
      if (!res.headersSent) send(res, 500, { error: "Something went wrong on the server" });
      else res.end();
    });
  });
}
