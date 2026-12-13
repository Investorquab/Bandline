/**
 * Replaces the publisher key, keeping the admin and the guards as they are.
 * Use it if the publisher key leaks or to rotate it.
 *
 *   RPC_URL=... ADMIN_KEYPAIR=path PUBLISHER_KEYPAIR=new-publisher-path pnpm --filter @tailfeed/server set-publisher
 *
 * Then point the server's PUBLISHER_KEYPAIR at the new file and restart it.
 */
import { Connection, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";
import { configPda, decodeConfig, setConfigIx } from "@tailfeed/sdk";
import { loadKeypair } from "../src/config.js";

async function main() {
  const rpc = process.env.RPC_URL || "https://api.devnet.solana.com";
  const adminPath = process.env.ADMIN_KEYPAIR;
  const publisherPath = process.env.PUBLISHER_KEYPAIR;
  if (!adminPath || !publisherPath)
    throw new Error("Set ADMIN_KEYPAIR and PUBLISHER_KEYPAIR (the new publisher) to keypair file paths");
  const admin = loadKeypair(adminPath, "Admin");
  const publisher = loadKeypair(publisherPath, "Publisher");
  const conn = new Connection(rpc, "confirmed");
  const info = await conn.getAccountInfo(configPda());
  if (!info) throw new Error("Tailfeed is not initialized on this cluster");
  const cfg = decodeConfig(info.data);
  if (!cfg.admin.equals(admin.publicKey)) {
    throw new Error(`ADMIN_KEYPAIR is not the admin (${cfg.admin.toBase58()})`);
  }
  if (cfg.publisher.equals(publisher.publicKey)) {
    console.log("That key is already the publisher.");
    return;
  }
  const tx = new Transaction().add(setConfigIx(admin.publicKey, cfg.admin, publisher.publicKey, cfg));
  const sig = await sendAndConfirmTransaction(conn, tx, [admin], { commitment: "confirmed" });
  console.log(`Publisher is now ${publisher.publicKey.toBase58()}. Transaction ${sig}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
