import { Connection } from "@solana/web3.js";
import { VAULT_POLICY } from "@tailfeed/sdk";
import { createApi } from "./api.js";
import { Chain } from "./chain.js";
import { coinGecko } from "./coingecko.js";
import { loadConfig } from "./config.js";
import { Feeder, systemClock } from "./feeder.js";
import { History } from "./history.js";
import { chooseTokens, loadTokens, saveTokens, type TrackedToken, validDecimals } from "./tokens.js";

async function initialTokens(cfg: ReturnType<typeof loadConfig>, cg: ReturnType<typeof coinGecko>) {
  if (cfg.pick.fixed.length > 0) {
    const info = await cg.tokenInfo(cfg.pick.fixed);
    const tokens: TrackedToken[] = [];
    for (const mint of cfg.pick.fixed) {
      const t = info.get(mint);
      if (!t || !validDecimals(t.decimals)) {
        console.warn(`skipping ${mint}: CoinGecko gave no decimals for it`);
        continue;
      }
      tokens.push({ mint, ...t });
    }
    return tokens;
  }
  const saved = loadTokens(cfg.dataDir);
  if (saved && saved.length > 0) return saved;
  const trending = await cg.trendingTokens(5);
  const fresh = cfg.pick.thinCount > 0 ? await cg.newTokens(3) : [];
  const picked = chooseTokens(trending, fresh, {
    ...cfg.pick,
    floorUsd: VAULT_POLICY.minReserveUsd,
  });
  saveTokens(cfg.dataDir, picked);
  console.log(`picked ${picked.length} tokens from CoinGecko trending and new Solana pools`);
  return picked;
}

async function main() {
  const cfg = loadConfig();
  const conn = new Connection(cfg.rpcUrl, "confirmed");
  const cg = coinGecko(cfg.cgBase, cfg.cgHeader, cfg.cgKey);
  const chain = new Chain(conn, cfg.relayer);
  const tokens = await initialTokens(cfg, cg);
  const history = new History(cfg.dataDir);
  const feeder = new Feeder(
    chain,
    cg,
    cfg.publisher,
    tokens,
    systemClock,
    history,
    cfg.limits.coinGeckoReadsPerHour,
  );
  feeder.stats.restoreFrom(cfg.dataDir);
  setInterval(() => feeder.stats.saveTo(cfg.dataDir), 30_000).unref();
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      history.saveNow();
      feeder.stats.saveTo(cfg.dataDir);
      process.exit(0);
    });
  }
  await feeder.refreshConfig();

  const cluster = cfg.rpcUrl.includes("devnet")
    ? "devnet"
    : cfg.rpcUrl.includes("127.0.0.1")
      ? "localnet"
      : "custom";
  const server = createApi({
    feeder,
    trustProxy: cfg.trustProxy,
    webDist: cfg.webDist,
    pullsPerIpPerMin: cfg.limits.perIpPerMin,
    pullsPerMin: cfg.limits.perMin,
    pullsPerHour: cfg.limits.perHour,
    cluster,
    keeper: cfg.keeper,
  });
  server.listen(cfg.port, cfg.host, () =>
    console.log(`bandline server on ${cfg.host}:${cfg.port}, ${tokens.length} tokens`),
  );

  if (cfg.keeper.enabled) {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        const results = await feeder.tick(cfg.keeper.heartbeatSecs, cfg.keeper.moveBps);
        const posted = results.filter((r) => r.outcome.kind === "posted").length;
        const held = results.filter((r) => r.outcome.kind === "held_back").length;
        if (posted || held) console.log(`keeper: posted ${posted}, held back ${held}`);
      } catch (e) {
        console.error("keeper pass failed:", e instanceof Error ? e.message : e);
      } finally {
        running = false;
      }
    };
    void run();
    setInterval(run, cfg.keeper.intervalSecs * 1000);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
