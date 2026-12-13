import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What the page draws: every post and every held-back move, per token, kept
 * for the last few hours and saved to DATA_DIR so a restart keeps the chart.
 */
export interface PostRecord {
  kind: "post" | "held";
  /** When the server read CoinGecko (the quote's observed time). */
  observedTs: number;
  /** When the post landed, or when the move was held back. */
  at: number;
  price: string;
  expo: number;
  bandBps: number;
  reserveUsdCents: string;
  moveBps: number | null;
  source: "keeper" | "pull";
  signature: string | null;
}

const PER_MINT = 360;
const LANDED_SAMPLES = 2000;

export class History {
  private readonly byMint = new Map<string, PostRecord[]>();
  /** Seconds from CoinGecko read to the post landing, most recent last. */
  readonly landedSecs: number[] = [];
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(private readonly dataDir: string | null = null) {
    if (dataDir) this.load();
  }

  add(mint: string, rec: PostRecord) {
    let list = this.byMint.get(mint);
    if (!list) {
      list = [];
      this.byMint.set(mint, list);
    }
    list.push(rec);
    if (list.length > PER_MINT) list.splice(0, list.length - PER_MINT);
    if (rec.kind === "post") {
      this.landedSecs.push(Math.max(0, rec.at - rec.observedTs));
      if (this.landedSecs.length > LANDED_SAMPLES) this.landedSecs.shift();
    }
    this.scheduleSave();
  }

  of(mint: string): PostRecord[] {
    return this.byMint.get(mint) ?? [];
  }

  /** Median and 90th percentile of read-to-landed seconds. */
  landed(): { samples: number; median: number | null; p90: number | null } {
    const s = [...this.landedSecs].sort((a, b) => a - b);
    if (s.length === 0) return { samples: 0, median: null, p90: null };
    const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? null;
    return { samples: s.length, median: at(0.5), p90: at(0.9) };
  }

  private file() {
    return this.dataDir ? join(this.dataDir, "history.json") : null;
  }

  private load() {
    const f = this.file();
    if (!f || !existsSync(f)) return;
    try {
      const raw = JSON.parse(readFileSync(f, "utf8")) as {
        byMint?: Record<string, PostRecord[]>;
        landedSecs?: number[];
      };
      for (const [mint, list] of Object.entries(raw.byMint ?? {})) {
        if (Array.isArray(list)) this.byMint.set(mint, list.slice(-PER_MINT));
      }
      for (const n of raw.landedSecs ?? []) if (typeof n === "number") this.landedSecs.push(n);
    } catch {
      // A damaged file only costs the chart its past; start fresh.
    }
  }

  private scheduleSave() {
    if (!this.dataDir || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 5000);
    this.saveTimer.unref();
  }

  saveNow() {
    const f = this.file();
    if (!f || !this.dataDir) return;
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${f}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ byMint: Object.fromEntries(this.byMint), landedSecs: this.landedSecs }),
    );
    renameSync(tmp, f);
  }
}
