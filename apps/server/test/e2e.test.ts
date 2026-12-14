/**
 * Runs the whole path on a local validator: picks tokens from a stand-in
 * CoinGecko, posts signed quotes, holds back a jump, serves the API, lets a
 * builder post a quote themselves, and runs the demo vault's check.
 * Skipped when solana-test-validator is not on PATH or the program builds
 * are missing (run `pnpm programs:build` first).
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { initializeIx, RISK, setConfigIx, TAILFEED_PROGRAM_ID, TAILVAULT_PROGRAM_ID } from "@tailfeed/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../src/api.js";
import { Chain } from "../src/chain.js";
import { coinGecko } from "../src/coingecko.js";
import { Feeder } from "../src/feeder.js";
import { DEFAULT_GUARDS } from "../src/guards.js";
import { pickTokens } from "../src/tokens.js";
import { FakeCoinGecko } from "./fake-coingecko.js";

const ROOT = resolve(__dirname, "../../..");
const FEED_SO = join(ROOT, "target/deploy/tailfeed.so");
const VAULT_SO = join(ROOT, "target/deploy/tailvault.so");

function hasValidator(): boolean {
  try {
    execFileSync("solana-test-validator", ["--version"], { stdio: "ignore" });
    return existsSync(FEED_SO) && existsSync(VAULT_SO);
  } catch {
    return false;
  }
}

const RPC_PORT = 18_899 + Math.floor(Math.random() * 500);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// biome-ignore lint/suspicious/noExplicitAny: test reads loosely shaped JSON
type Json = any;
const json = async (res: Response | Promise<Response>): Promise<Json> => (await res).json();

describe.skipIf(!hasValidator())("end to end on a local validator", () => {
  let validator: ChildProcess;
  let ledger: string;
  let conn: Connection;
  const fake = new FakeCoinGecko();
  const admin = Keypair.generate();
  const relayer = Keypair.generate();
  const publisher = Keypair.generate();
  const liquid = Keypair.generate().publicKey.toBase58();
  const thin = Keypair.generate().publicKey.toBase58();
  let feeder: Feeder;

  beforeAll(async () => {
    ledger = mkdtempSync(join(tmpdir(), "tailfeed-ledger-"));
    validator = spawn(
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
        FEED_SO,
        admin.publicKey.toBase58(),
        "--bpf-program",
        TAILVAULT_PROGRAM_ID.toBase58(),
        VAULT_SO,
      ],
      { stdio: "ignore" },
    );
    conn = new Connection(`http://127.0.0.1:${RPC_PORT}`, "confirmed");
    for (let i = 0; i < 60; i++) {
      try {
        if ((await conn.getSlot()) > 2) break;
      } catch {}
      await sleep(500);
    }
    for (const k of [admin, relayer]) {
      const sig = await conn.requestAirdrop(k.publicKey, 10 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
    }
    await sendAndConfirmTransaction(
      conn,
      new Transaction().add(initializeIx(admin.publicKey, publisher.publicKey, DEFAULT_GUARDS)),
      [admin],
      { commitment: "confirmed" },
    );

    await fake.start();
    fake.tokens.set(liquid, {
      price: "0.04127",
      reserve: "1000000.123456789012345678901234567890",
      volume: "250000.5",
      symbol: "LQD",
      decimals: 6,
      poolReserve: "800000",
      mintAuthority: "no",
      freezeAuthority: "no",
      isHoneypot: false,
    });
    fake.tokens.set(thin, {
      price: "0.000002214500001",
      reserve: "24000.99",
      volume: "900",
      symbol: "THN",
      decimals: 9,
      poolReserve: "40000",
    });
    const cg = coinGecko(fake.base, "x-cg-pro-api-key", "test-key");
    const tokens = pickTokens(await cg.trendingTokens(1), 10, 30_000, 20_000_000);
    feeder = new Feeder(new Chain(conn, relayer), cg, publisher, tokens);
  }, 90_000);

  afterAll(async () => {
    validator?.kill("SIGKILL");
    await fake.stop();
    if (ledger) rmSync(ledger, { recursive: true, force: true });
  });

  it("picks both tokens from trending pools", () => {
    expect(feeder.tokens.map((t) => t.symbol).sort()).toEqual(["LQD", "THN"]);
  });

  it("refuses to run with a publisher the chain doesn't know", async () => {
    const other = new Feeder(new Chain(conn, relayer), feeder.cg, Keypair.generate(), []);
    await expect(other.refreshConfig()).rejects.toThrow(/different key/);
  });

  it("lets the admin replace the publisher, and back", async () => {
    const cfg = await feeder.chain.readConfig();
    if (!cfg) throw new Error("no config");
    const next = Keypair.generate();
    const set = (pub: PublicKey) =>
      sendAndConfirmTransaction(
        conn,
        new Transaction().add(setConfigIx(admin.publicKey, admin.publicKey, pub, cfg)),
        [admin],
        {
          commitment: "confirmed",
        },
      );
    await set(next.publicKey);
    expect((await feeder.chain.readConfig())?.publisher.equals(next.publicKey)).toBe(true);
    await expect(feeder.refreshConfig()).rejects.toThrow(/different key/);
    // Someone else can't do it.
    const outsider = Keypair.generate();
    await conn.confirmTransaction(
      await conn.requestAirdrop(outsider.publicKey, LAMPORTS_PER_SOL),
      "confirmed",
    );
    await expect(
      sendAndConfirmTransaction(
        conn,
        new Transaction().add(setConfigIx(outsider.publicKey, outsider.publicKey, outsider.publicKey, cfg)),
        [outsider],
        { commitment: "confirmed" },
      ),
    ).rejects.toThrow();
    await set(publisher.publicKey);
    await feeder.refreshConfig();
  }, 60_000);

  it("creates feeds and posts signed quotes", async () => {
    const results = await feeder.tick(90, 50);
    expect(results.map((r) => r.outcome.kind)).toEqual(["posted", "posted"]);
    const feeds = await feeder.chain.readFeeds([new PublicKey(liquid), new PublicKey(thin)]);
    const f = feeds.get(liquid);
    expect(f?.price).toBe(4127n);
    expect(f?.expo).toBe(-5);
    expect(f?.reserveUsdCents).toBe(100_000_012n);
    expect(f?.bandBps).toBe(44);
    expect(f?.updates).toBe(1n);
    expect(f?.riskFlags).toBe(0);
    expect(f?.emaE18).toBe(41_270_000_000_000_000n);
    expect(feeds.get(thin)?.price).toBe(2214500001n);
    // CoinGecko says nothing about THN's authorities: signed as unknown, not as safe.
    expect(feeds.get(thin)?.riskFlags).toBe(
      RISK.MINT_AUTHORITY_UNKNOWN | RISK.FREEZE_AUTHORITY_UNKNOWN | RISK.HONEYPOT_UNKNOWN,
    );
  }, 60_000);

  it("skips a post when nothing moved", async () => {
    await sleep(1100);
    const results = await feeder.tick(90, 50);
    expect(results.every((r) => r.outcome.kind === "skipped")).toBe(true);
  }, 30_000);

  it("runs the vault's check: allowed, too large, thin", async () => {
    // 100,000 LQD at the low edge of a 44 bps band: 4,127 * 0.9956 = 4,108.84. Sold into a
    // pool with $500,000.06 a side that returns 4,075.35, and 40% of it is 1,630.14.
    const ok = await feeder.chain.simulateBorrow(new PublicKey(liquid), 100_000_000_000n, 163_014n);
    expect(ok.allowed).toBe(true);
    const big = await feeder.chain.simulateBorrow(new PublicKey(liquid), 100_000_000_000n, 163_015n);
    expect(big).toMatchObject({ allowed: false, reason: "BorrowTooLarge" });
    const th = await feeder.chain.simulateBorrow(new PublicKey(thin), 1_000_000_000n, 1n);
    expect(th).toMatchObject({ allowed: false, reason: "ThinLiquidity" });
  }, 30_000);

  it("holds back a 50% jump during the cooldown", async () => {
    // biome-ignore lint/style/noNonNullAssertion: set in beforeAll
    fake.tokens.get(liquid)!.price = "0.0619";
    await sleep(1100);
    const results = await feeder.tick(90, 50);
    const r = results.find((x) => x.mint === liquid)?.outcome;
    expect(r?.kind).toBe("held_back");
    if (r?.kind === "held_back") expect(r.moveBps).toBe(4_998);
    expect(feeder.statusOf(liquid).coolingUntil).not.toBeNull();
    // biome-ignore lint/style/noNonNullAssertion: set in beforeAll
    fake.tokens.get(liquid)!.price = "0.04150";
  }, 30_000);

  describe("HTTP API", () => {
    let base = "";
    let server: ReturnType<typeof createApi>;
    beforeAll(async () => {
      // The keeper read and posted a moment ago; these tests are about the pull itself.
      feeder.pullGapSecs = 0;
      feeder.priceCacheSecs = 0;
      server = createApi({
        feeder,
        trustProxy: false,
        webDist: "",
        pullsPerIpPerMin: 2,
        pullsPerMin: 10,
        cluster: "localnet",
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("lists feeds with the vault's verdict", async () => {
      const body = await json(fetch(`${base}/api/feeds`));
      expect(body.tokens).toHaveLength(2);
      const lqd = body.tokens.find((t: { symbol: string }) => t.symbol === "LQD");
      expect(lqd.feed.price).toBe("4127");
      expect(lqd.vault.ok).toBe(true);
      const thn = body.tokens.find((t: { symbol: string }) => t.symbol === "THN");
      expect(thn.vault).toEqual({ ok: false, refusal: { kind: "thin_liquidity", reserveUsd: 24000 } });
    });

    it("posts on a visitor's pull and rate limits", async () => {
      await sleep(1100);
      const pull = () =>
        fetch(`${base}/api/pull`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mint: liquid }),
        });
      const first = await pull();
      const body = await json(first);
      if (first.status !== 200) console.log("pull answered", first.status, JSON.stringify(body));
      expect(first.status).toBe(200);
      expect(body.outcome.kind).toBe("posted");
      expect(body.feed.price).toBe("415");
      await pull();
      expect((await pull()).status).toBe(429);
    }, 30_000);

    it("hands a builder a signed quote they can post themselves", async () => {
      await sleep(1100);
      const before = (await feeder.chain.readFeeds([new PublicKey(liquid)])).get(liquid)?.updates ?? 0n;
      const body = await json(fetch(`${base}/api/quote?mint=${liquid}`));
      const ixs = body.instructions.map(
        (ix: {
          programId: string;
          keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
          data: string;
        }) =>
          new TransactionInstruction({
            programId: new PublicKey(ix.programId),
            keys: ix.keys.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })),
            data: Buffer.from(ix.data, "base64"),
          }),
      );
      const builder = Keypair.generate();
      await conn.confirmTransaction(
        await conn.requestAirdrop(builder.publicKey, LAMPORTS_PER_SOL),
        "confirmed",
      );
      await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [builder], {
        commitment: "confirmed",
      });
      const f = (await feeder.chain.readFeeds([new PublicKey(liquid)])).get(liquid);
      expect(f?.updates).toBe(before + 1n);
    }, 30_000);

    it("posts a fresh price and runs the vault's check in one transaction", async () => {
      await sleep(1100);
      const gap = feeder.pullGapSecs;
      feeder.pullGapSecs = 0;
      try {
        const r = await feeder.pullAndBorrow(liquid, 100_000_000_000n, 100n);
        if (r.kind !== "posted") console.log("pull and borrow:", JSON.stringify(r));
        expect(r.kind).toBe("posted");
        if (r.kind !== "posted") return;
        expect(r.vaultLogs?.some((l) => l.startsWith("tailvault: collateral"))).toBe(true);
        const tx = await conn.getTransaction(r.signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        const keys = tx?.transaction.message.staticAccountKeys ?? [];
        const programs = (tx?.transaction.message.compiledInstructions ?? []).map((ix) =>
          keys[ix.programIdIndex]?.toBase58(),
        );
        expect(programs).toEqual([
          "Ed25519SigVerify111111111111111111111111111",
          feeder.chain.feedProgram.toBase58(),
          feeder.chain.vaultProgram.toBase58(),
        ]);

        // A borrow the vault refuses sends nothing: the post would be undone with it.
        await sleep(1100);
        const before = (await feeder.chain.readFeeds([new PublicKey(thin)])).get(thin)?.updates;
        const no = await feeder.pullAndBorrow(thin, 1_000_000_000n, 1n);
        expect(no).toMatchObject({ kind: "vault_refused", reason: "ThinLiquidity" });
        const after = (await feeder.chain.readFeeds([new PublicKey(thin)])).get(thin)?.updates;
        expect(after).toBe(before);
      } finally {
        feeder.pullGapSecs = gap;
      }
    }, 60_000);

    it("rejects tokens it doesn't track and bad numbers", async () => {
      const r1 = await fetch(`${base}/api/quote?mint=${Keypair.generate().publicKey.toBase58()}`);
      expect(r1.status).toBe(404);
      const r2 = await fetch(`${base}/api/check-borrow`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mint: liquid, collateralAmount: "-1", borrowUsdCents: "1" }),
      });
      expect(r2.status).toBe(400);
      const r3 = await fetch(`${base}/api/check-borrow`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mint: liquid, collateralAmount: "1000000000", borrowUsdCents: "1" }),
      });
      expect(await json(r3)).toMatchObject({ allowed: true });
      expect((await json(fetch(`${base}/api/stats`))).borrowChecks.allowed).toBe(1);
    }, 30_000);

    it("keeps each token's posts and held-back moves for the chart", async () => {
      const body = await json(fetch(`${base}/api/history?mint=${liquid}`));
      const kinds = body.records.map((r: { kind: string }) => r.kind);
      expect(kinds).toContain("post");
      expect(kinds).toContain("held");
      const post = body.records.find((r: { kind: string }) => r.kind === "post");
      expect(post.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,90}$/);
      expect(post.bandBps).toBeGreaterThan(0);
      const stats = await json(fetch(`${base}/api/stats`));
      expect(stats.landedSecs.samples).toBeGreaterThan(0);
      expect(stats.landedSecs.median).toBeGreaterThanOrEqual(0);
      expect((await fetch(`${base}/api/history?mint=nope`)).status).toBe(404);
    }, 30_000);
  });
});
