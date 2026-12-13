/**
 * Development only: the whole stack on this machine, with no keys and no
 * network. Starts solana-test-validator with both programs, a local
 * stand-in for CoinGecko with made-up test tokens whose prices wander,
 * the keeper and the API with the built page.
 *
 *   pnpm programs:build && pnpm --filter @tailfeed/web build
 *   pnpm --filter @tailfeed/server local-demo      # then open http://127.0.0.1:8787
 *
 * Every number on the page in this mode is made up and the header says
 * "Local validator". Real prices need COINGECKO_API_KEY and `pnpm start`.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  sendAndConfirmTransaction,
  Transaction,
} from "@solana/web3.js";
import { initializeIx, TAILFEED_PROGRAM_ID, TAILVAULT_PROGRAM_ID } from "@tailfeed/sdk";
import { createApi } from "../src/api.js";
import { Chain } from "../src/chain.js";
import { coinGecko } from "../src/coingecko.js";
import { Feeder } from "../src/feeder.js";
import { DEFAULT_GUARDS } from "../src/guards.js";
import { History } from "../src/history.js";
import { pickTokens } from "../src/tokens.js";
import { FakeCoinGecko } from "../test/fake-coingecko.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const RPC_PORT = Number(process.env.DEMO_RPC_PORT || 18_899);
const PORT = Number(process.env.PORT || 8787);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Walker {
  mint: string;
  symbol: string;
  price: number;
  reserve: number;
  decimals: number;
  /** Seconds after start when the price jumps by this factor, once. */
  jumpAt?: number;
  jumpBy?: number;
  frozen?: boolean;
  gone?: boolean;
  /** What the stand-in token info says; left out, CoinGecko says nothing. */
  mintAuthority?: string;
  freezeAuthority?: string;
  isHoneypot?: boolean;
}

const SAFE = { mintAuthority: "no", freezeAuthority: "no", isHoneypot: false };

function fmt(n: number): string {
  return n.toPrecision(10).replace(/0+$/, "").replace(/\.$/, "");
}

async function main() {
  const ledger = mkdtempSync(join(tmpdir(), "tailfeed-demo-"));
  const admin = Keypair.generate();
  const validator = spawn(
    "solana-test-validator",
    [
      "--reset",
      "--quiet",
      "--ledger",
      ledger,
      "--rpc-port",
      String(RPC_PORT),
      "--faucet-port",
      String(RPC_PORT + 1001),
      "--gossip-port",
      String(RPC_PORT + 1002),
      "--dynamic-port-range",
      `${RPC_PORT + 1003}-${RPC_PORT + 1030}`,
      "--upgradeable-program",
      TAILFEED_PROGRAM_ID.toBase58(),
      join(ROOT, "target/deploy/tailfeed.so"),
      admin.publicKey.toBase58(),
      "--bpf-program",
      TAILVAULT_PROGRAM_ID.toBase58(),
      join(ROOT, "target/deploy/tailvault.so"),
    ],
    { stdio: "ignore" },
  );
  const stop = () => {
    validator.kill("SIGKILL");
    rmSync(ledger, { recursive: true, force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const conn = new Connection(`http://127.0.0.1:${RPC_PORT}`, "confirmed");
  for (let i = 0; i < 120; i++) {
    try {
      if ((await conn.getSlot()) > 2) break;
    } catch {}
    await sleep(500);
  }
  const relayer = Keypair.generate();
  const publisher = Keypair.generate();
  for (const k of [admin, relayer]) {
    const sig = await conn.requestAirdrop(k.publicKey, 50 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
  }
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(initializeIx(admin.publicKey, publisher.publicKey, DEFAULT_GUARDS)),
    [admin],
    { commitment: "confirmed" },
  );

  const fake = new FakeCoinGecko();
  await fake.start();
  const walkers: Walker[] = [
    { symbol: "TESTA", price: 0.04127, reserve: 2_310_000, decimals: 6, ...SAFE },
    { symbol: "TESTB", price: 0.01893, reserve: 868_000, decimals: 6, ...SAFE },
    { symbol: "TESTC", price: 1.274, reserve: 4_120_000, decimals: 9, ...SAFE },
    { symbol: "TESTD", price: 0.000734, reserve: 8_412, decimals: 6 },
    { symbol: "TESTE", price: 0.08251, reserve: 1_920_000, decimals: 6, jumpAt: 150, jumpBy: 1.41, ...SAFE },
    { symbol: "TESTF", price: 0.00917, reserve: 541_000, decimals: 6, frozen: true, ...SAFE },
    // Its issuer can still mint: the vault refuses it whatever the price.
    { symbol: "TESTG", price: 0.2318, reserve: 1_240_000, decimals: 6, ...SAFE, mintAuthority: "yes" },
  ].map((w) => ({ ...w, mint: Keypair.generate().publicKey.toBase58() }));
  const started = Date.now();
  const publish = () => {
    for (const w of walkers) {
      if (w.gone) continue;
      fake.tokens.set(w.mint, {
        price: fmt(w.price),
        reserve: fmt(w.reserve),
        volume: fmt(w.reserve * 0.08),
        symbol: w.symbol,
        decimals: w.decimals,
        poolReserve: fmt(w.reserve),
        mintAuthority: w.mintAuthority ?? null,
        freezeAuthority: w.freezeAuthority ?? null,
        isHoneypot: w.isHoneypot ?? null,
      });
    }
  };
  publish();
  setInterval(() => {
    const t = (Date.now() - started) / 1000;
    for (const w of walkers) {
      if (w.frozen && t > 60) {
        // CoinGecko stops answering for it, so its feed goes stale.
        w.gone = true;
        fake.tokens.delete(w.mint);
        continue;
      }
      w.price *= 1 + (Math.random() - 0.5) * 0.012;
      w.reserve *= 1 + (Math.random() - 0.5) * 0.004;
      if (w.jumpAt && w.jumpBy && t >= w.jumpAt) {
        w.price *= w.jumpBy;
        w.jumpAt = undefined;
      }
    }
    publish();
  }, 10_000);

  const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
  const tokens = pickTokens(await cg.trendingTokens(1), 24, 0, 1e12);
  const history = new History(null);
  const feeder = new Feeder(new Chain(conn, relayer), cg, publisher, tokens, undefined, history);
  await feeder.refreshConfig();
  const keeper = { enabled: true, intervalSecs: 10, heartbeatSecs: 30, moveBps: 50 };
  createApi({
    feeder,
    trustProxy: false,
    webDist: resolve(ROOT, "apps/web/dist"),
    pullsPerIpPerMin: 20,
    pullsPerMin: 120,
    cluster: "localnet",
    keeper,
  }).listen(PORT, "127.0.0.1", () =>
    console.log(`local demo on http://127.0.0.1:${PORT} (made-up test tokens)`),
  );

  const run = async () => {
    try {
      await feeder.tick(keeper.heartbeatSecs, keeper.moveBps);
    } catch (e) {
      console.error("keeper pass failed:", e instanceof Error ? e.message : e);
    }
  };
  await run();
  setInterval(run, keeper.intervalSecs * 1000);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
