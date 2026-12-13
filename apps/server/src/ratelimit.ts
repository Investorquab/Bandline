/** Fixed one-minute windows, per key and overall. */
export class RateLimit {
  private window = 0;
  private total = 0;
  private perKey = new Map<string, number>();

  constructor(
    private readonly perKeyLimit: number,
    private readonly totalLimit: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Returns seconds to wait, or 0 if the call may go ahead (and counts it). */
  take(key: string): number {
    const t = this.now();
    const w = Math.floor(t / 60_000);
    if (w !== this.window) {
      this.window = w;
      this.total = 0;
      this.perKey.clear();
    }
    const used = this.perKey.get(key) ?? 0;
    if (used >= this.perKeyLimit || this.total >= this.totalLimit) {
      return Math.max(1, Math.ceil(((w + 1) * 60_000 - t) / 1000));
    }
    this.perKey.set(key, used + 1);
    this.total += 1;
    return 0;
  }
}

/** Runs tasks for the same key one after another. */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
