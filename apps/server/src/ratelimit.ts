/** Fixed windows (one minute unless given), per key and overall. */
export class RateLimit {
  private window = 0;
  private total = 0;
  private perKey = new Map<string, number>();

  constructor(
    private readonly perKeyLimit: number,
    private readonly totalLimit: number,
    private readonly now: () => number = () => Date.now(),
    private readonly windowMs = 60_000,
  ) {}

  private roll(): number {
    const t = this.now();
    const w = Math.floor(t / this.windowMs);
    if (w !== this.window) {
      this.window = w;
      this.total = 0;
      this.perKey.clear();
    }
    return t;
  }

  private waitSecs(t: number): number {
    return Math.max(1, Math.ceil(((this.window + 1) * this.windowMs - t) / 1000));
  }

  /** Seconds to wait if the overall limit is reached, without counting anything. */
  full(): number {
    const t = this.roll();
    return this.total >= this.totalLimit ? this.waitSecs(t) : 0;
  }

  /** Returns seconds to wait, or 0 if the call may go ahead (and counts it). */
  take(key: string): number {
    const t = this.roll();
    const used = this.perKey.get(key) ?? 0;
    if (used >= this.perKeyLimit || this.total >= this.totalLimit) return this.waitSecs(t);
    this.perKey.set(key, used + 1);
    this.total += 1;
    return 0;
  }
}

/** Callers asking for the same key while a task runs share its result. */
export class SingleFlight<T> {
  private inflight = new Map<string, Promise<T>>();

  run(key: string, task: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key);
    if (running) return running;
    const p = task().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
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
