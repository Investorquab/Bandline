import {
  type Connection,
  type Keypair,
  PublicKey,
  SendTransactionError,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  CONFIG_SIZE,
  type Config,
  checkBorrowIx,
  configPda,
  createFeedIx,
  decodeConfig,
  decodeFeed,
  type Feed,
  feedPda,
  postInstructions,
  type SignedQuote,
  TAILFEED_PROGRAM_ID,
  TAILVAULT_PROGRAM_ID,
} from "@tailfeed/sdk";

export const FEED_ERRORS = [
  "MissingSignatureCheck",
  "BadSignatureLayout",
  "UnknownPublisher",
  "BadQuote",
  "QuoteTooOld",
  "QuoteFromFuture",
  "QuoteNotNewer",
  "PriceJumped",
  "BadPrice",
  "BadConfig",
] as const;

export const VAULT_ERRORS = [
  "FeedNeverPosted",
  "FeedStale",
  "ThinLiquidity",
  "BandTooWide",
  "BadPrice",
  "BorrowTooLarge",
  "MathOverflow",
  "PriceMovingFast",
  "TokenRisk",
] as const;

/** Finds an Anchor custom error code (6000 + n) in an error or its logs. */
export function customCode(err: unknown, logs: string[] = []): number | null {
  const text = `${JSON.stringify(err ?? null)} ${logs.join(" ")} ${err instanceof Error ? err.message : ""}`;
  const m = /"Custom":(\d+)|custom program error: 0x([0-9a-f]+)|Error Number: (\d+)/i.exec(text);
  if (!m) return null;
  if (m[1]) return Number(m[1]);
  if (m[2]) return Number.parseInt(m[2], 16);
  return Number(m[3]);
}

export function errorName(code: number | null, names: readonly string[]): string | null {
  if (code === null || code < 6000) return null;
  return names[code - 6000] ?? null;
}

/** The demo vault's own log lines, without the runtime's prefix. */
export function vaultLines(logs: string[]): string[] {
  return logs
    .filter((l) => l.startsWith("Program log: tailvault:"))
    .map((l) => l.replace("Program log: ", ""));
}

/** The index of the instruction a transaction error came from, if it names one. */
export function failedInstruction(err: unknown): number | null {
  const ie = (err as { InstructionError?: [number, unknown] } | null)?.InstructionError;
  return Array.isArray(ie) && typeof ie[0] === "number" ? ie[0] : null;
}

export class PostError extends Error {
  constructor(
    message: string,
    readonly name_: string | null,
    readonly logs: string[],
  ) {
    super(message);
  }
}

export class Chain {
  readonly feedProgram: PublicKey;
  readonly vaultProgram: PublicKey;

  constructor(
    readonly conn: Connection,
    readonly relayer: Keypair,
    feedProgram = TAILFEED_PROGRAM_ID,
    vaultProgram = TAILVAULT_PROGRAM_ID,
  ) {
    this.feedProgram = feedProgram;
    this.vaultProgram = vaultProgram;
  }

  async readConfig(): Promise<Config | null> {
    const acc = await this.conn.getAccountInfo(configPda(this.feedProgram), "confirmed");
    if (!acc || acc.data.length < CONFIG_SIZE || !acc.owner.equals(this.feedProgram)) return null;
    return decodeConfig(acc.data);
  }

  async readFeeds(mints: PublicKey[]): Promise<Map<string, Feed | null>> {
    const out = new Map<string, Feed | null>();
    for (let i = 0; i < mints.length; i += 100) {
      const batch = mints.slice(i, i + 100);
      const infos = await this.conn.getMultipleAccountsInfo(
        batch.map((m) => feedPda(m, this.feedProgram)),
        "confirmed",
      );
      batch.forEach((m, j) => {
        const info = infos[j];
        out.set(m.toBase58(), info?.owner.equals(this.feedProgram) ? decodeFeed(info.data) : null);
      });
    }
    return out;
  }

  private async send(ixs: TransactionInstruction[]) {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: this.relayer.publicKey,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([this.relayer]);
    let sig: string;
    try {
      sig = await this.conn.sendTransaction(tx);
    } catch (e) {
      const logs =
        e instanceof SendTransactionError ? ((await e.getLogs(this.conn).catch(() => [])) ?? []) : [];
      throw new PostError("the transaction was refused", errorName(customCode(e, logs), FEED_ERRORS), logs);
    }
    const err = await this.waitFor(sig, lastValidBlockHeight, tx.serialize());
    if (err) {
      const tx = await this.conn.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      const logs = tx?.meta?.logMessages ?? [];
      throw new PostError("the transaction failed", errorName(customCode(err, logs), FEED_ERRORS), logs);
    }
    return sig;
  }

  /**
   * Polls for confirmation instead of using a websocket subscription, and
   * sends the transaction again every two seconds until it lands or its
   * blockhash expires, so a dropped send does not stall the keeper.
   * Returns the transaction error, or null when it succeeded.
   */
  private async waitFor(sig: string, lastValidBlockHeight: number, raw: Uint8Array): Promise<unknown> {
    // Sending the same signed bytes again is safe: it can only land once.
    for (let round = 1; ; round++) {
      const { value } = await this.conn.getSignatureStatuses([sig]);
      const st = value[0];
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        return st.err ?? null;
      }
      if ((await this.conn.getBlockHeight("confirmed")) > lastValidBlockHeight) {
        throw new PostError("the transaction expired before it landed", null, []);
      }
      if (round % 5 === 0) {
        await this.conn
          .sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 })
          .catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  async createFeed(mint: PublicKey): Promise<string> {
    return this.send([createFeedIx(this.relayer.publicKey, mint, this.feedProgram)]);
  }

  /** Posts a signed quote; `then` runs after the post in the same transaction. */
  async post(signed: SignedQuote, then: TransactionInstruction[] = []): Promise<string> {
    return this.send([...postInstructions(signed, this.feedProgram), ...then]);
  }

  /** The demo vault's borrow check, for a transaction of its own or after a post. */
  borrowCheckIx(mint: PublicKey, amount: bigint, borrowCents: bigint): TransactionInstruction {
    return checkBorrowIx(mint, amount, borrowCents, this.feedProgram, this.vaultProgram);
  }

  /** Runs instructions without signing or paying anything. */
  async simulate(ixs: TransactionInstruction[]): Promise<{ err: unknown; logs: string[] }> {
    const { blockhash } = await this.conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: this.relayer.publicKey,
      recentBlockhash: blockhash,
      instructions: ixs,
    }).compileToV0Message();
    const sim = await this.conn.simulateTransaction(new VersionedTransaction(msg), {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });
    return { err: sim.value.err ?? null, logs: sim.value.logs ?? [] };
  }

  /** The program logs of a landed transaction. */
  async logsOf(signature: string): Promise<string[]> {
    const tx = await this.conn.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    return tx?.meta?.logMessages ?? [];
  }

  /** Runs the demo vault's check without signing or paying anything. */
  async simulateBorrow(mint: PublicKey, amount: bigint, borrowCents: bigint) {
    const { err, logs } = await this.simulate([this.borrowCheckIx(mint, amount, borrowCents)]);
    if (!err) return { allowed: true as const, logs: vaultLines(logs) };
    return {
      allowed: false as const,
      reason: errorName(customCode(err, logs), VAULT_ERRORS) ?? "Unknown",
      logs: vaultLines(logs),
    };
  }
}

export function toKey(s: string): PublicKey | null {
  try {
    return new PublicKey(s);
  } catch {
    return null;
  }
}
