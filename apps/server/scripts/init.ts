/**
 * One-time setup on a cluster: creates Tailfeed's config with the publisher
 * key and the guard settings. Run after deploying the programs.
 *
 *   RPC_URL=... ADMIN_KEYPAIR=path PUBLISHER_KEYPAIR=path pnpm --filter @tailfeed/server init-config
 *
 * The admin pays rent and can later change the publisher or the guards.
 */
import { Connection, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";
import { configPda, initializeIx } from "@tailfeed/sdk";
import { loadKeypair } from "../src/config.js";
import { DEFAULT_GUARDS } from "../src/guards.js";

async function main() {
  const rpc = process.env.RPC_URL || "https://api.devnet.solana.com";
  const adminPath = process.env.ADMIN_KEYPAIR;
  const publisherPath = process.env.PUBLISHER_KEYPAIR;
  if (!adminPath || !publisherPath)
    throw new Error("Set ADMIN_KEYPAIR and PUBLISHER_KEYPAIR to keypair file paths");
  const admin = loadKeypair(adminPath, "Admin");
  const publisher = loadKeypair(publisherPath, "Publisher");
  const conn = new Connection(rpc, "confirmed");
  if (await conn.getAccountInfo(configPda())) {
    console.log("Tailfeed is already initialized on this cluster.");
    return;
  }
  const tx = new Transaction().add(initializeIx(admin.publicKey, publisher.publicKey, DEFAULT_GUARDS));
  const sig = await sendAndConfirmTransaction(conn, tx, [admin], { commitment: "confirmed" });
  console.log(`Initialized. Publisher ${publisher.publicKey.toBase58()}. Transaction ${sig}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
