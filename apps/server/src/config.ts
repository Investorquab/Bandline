import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

export interface Config {
  cgKey: string;
  cgBase: string;
  cgHeader: string;
  rpcUrl: string;
  publisher: Keypair;
  relayer: Keypair;
  dataDir: string;
  port: number;
  host: string;
  trustProxy: boolean;
  webDist: string;
  keeper: {
    enabled: boolean;
    intervalSecs: number;
    heartbeatSecs: number;
    moveBps: number;
  };
  pick: {
    count: number;
    minReserveUsd: number;
    maxReserveUsd: number;
    thinCount: number;
    thinMinUsd: number;
    fixed: string[];
  };
  limits: { perIpPerMin: number; perMin: number; perHour: number; coinGeckoReadsPerHour: number };
}

type Env = Record<string, string | undefined>;

function num(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${key} must be a non-negative number`);
  return n;
}

export function loadKeypair(path: string, label: string): Keypair {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`${label} keypair file not found at the path you set`);
  }
  const bytes = JSON.parse(raw);
  if (!Array.isArray(bytes) || bytes.length !== 64)
    throw new Error(`${label} keypair file is not a 64-byte array`);
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

export function loadConfig(env: Env = process.env): Config {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is not set (see apps/server/.env.example)`);
    return v;
  };
  const publisher = loadKeypair(need("PUBLISHER_KEYPAIR"), "Publisher");
  const relayer = loadKeypair(need("RELAYER_KEYPAIR"), "Relayer");
  if (publisher.publicKey.equals(relayer.publicKey)) {
    throw new Error("Use different keypairs for the publisher and the relayer");
  }
  return {
    cgKey: need("COINGECKO_API_KEY"),
    cgBase: (env.COINGECKO_BASE_URL || "https://pro-api.coingecko.com/api/v3").replace(/\/+$/, ""),
    cgHeader: env.COINGECKO_KEY_HEADER || "x-cg-pro-api-key",
    rpcUrl: env.RPC_URL || "https://api.devnet.solana.com",
    publisher,
    relayer,
    dataDir: env.DATA_DIR || "./data",
    port: num(env, "PORT", 8787),
    host: env.HOST || "127.0.0.1",
    trustProxy: env.TRUST_PROXY === "1",
    webDist: env.WEB_DIST ?? "",
    keeper: {
      enabled: env.KEEPER_ENABLED !== "0",
      intervalSecs: Math.max(5, num(env, "KEEPER_INTERVAL_SECS", 30)),
      heartbeatSecs: Math.max(10, num(env, "KEEPER_HEARTBEAT_SECS", 90)),
      moveBps: num(env, "KEEPER_MOVE_BPS", 50),
    },
    pick: {
      count: Math.min(100, Math.max(1, num(env, "PICK_COUNT", 24))),
      minReserveUsd: num(env, "PICK_MIN_RESERVE_USD", 30_000),
      maxReserveUsd: num(env, "PICK_MAX_RESERVE_USD", 20_000_000),
      thinCount: Math.min(10, Math.max(0, num(env, "PICK_THIN_COUNT", 3))),
      thinMinUsd: num(env, "PICK_THIN_MIN_RESERVE_USD", 2_000),
      fixed: (env.TOKENS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    limits: {
      perIpPerMin: num(env, "PULLS_PER_IP_PER_MIN", 6),
      perMin: num(env, "PULLS_PER_MIN", 30),
      // Posts sent for visitors in an hour: each costs the relayer a fee.
      perHour: num(env, "PULLS_PER_HOUR", 300),
      // CoinGecko reads for pulls and quotes in an hour, on top of the keeper's.
      coinGeckoReadsPerHour: num(env, "COINGECKO_READS_PER_HOUR", 300),
    },
  };
}
