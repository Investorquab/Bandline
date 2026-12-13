import { Connection } from "@solana/web3.js";
import { createApi } from "./api.js";
import { Chain } from "./chain.js";
import { coinGecko } from "./coingecko.js";
import { loadConfig } from "./config.js";
import { Feeder } from "./feeder.js";
import { loadTokens, pickTokens, saveTokens, type TrackedToken } from "./tokens.js";

async function chooseTokens(cfg: ReturnType<typeof loadConfig>, cg: ReturnType<typeof coinGecko>) {
  if (cfg.pick.fixed.length > 0) {
    return cfg.pick.fixed.map<TrackedToken>((mint) => ({
      mint,
      symbol: "",
      name: "",
      decimals: 0,
      imageUrl: null,
    }));
  }
  const saved = loadTokens(cfg.dataDir);
  if (saved && saved.length > 0) return saved;
  const pools = await cg.trendingTokens(5);
  const picked = pickTokens(pools, cfg.pick.count, cfg.pick.minReserveUsd, cfg.pick.maxReserveUsd);
  saveTokens(cfg.dataDir, picked);
  console.log(`picked ${picked.length} tokens from CoinGecko trending Solana pools`);
  return picked;
}

async function main() {
  const cfg = loadConfig();
  const conn = new Connection(cfg.rpcUrl, "confirmed");
  const cg = coinGecko(cfg.cgBase, cfg.cgHeader, cfg.cgKey);
  const chain = new Chain(conn, cfg.relayer);
  const tokens = await chooseTokens(cfg, cg);
  const feeder = new Feeder(chain, cg, cfg.publisher, tokens);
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
    cluster,
  });
  server.listen(cfg.port, () => console.log(`tailfeed server on port ${cfg.port}, ${tokens.length} tokens`));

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
