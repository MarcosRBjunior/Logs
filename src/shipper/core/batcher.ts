export interface BatcherOptions<T> {
  readonly maxEntries: number;
  readonly maxBytes: number;
  /** Upper bound of entries held (buffered plus the batch in flight); the oldest buffered ones are dropped first. */
  readonly maxPending: number;
  readonly flushIntervalMs: number;
  readonly sizeOf: (item: T) => number;
  /** Must handle its own retries; a rejection drops the batch through onError. */
  readonly send: (batch: T[]) => Promise<void>;
  /** An exception thrown here is swallowed so the drain loop keeps going. */
  readonly onError: (error: unknown, batch: T[]) => void;
  readonly onDrop: (count: number) => void;
}

/**
 * Size/time-bounded batching with a single in-flight send.
 * Only full batches are sent eagerly; a partial batch waits for the interval timer
 * unless flush()/close() asked for everything. This keeps batches large under load.
 */
export class Batcher<T> {
  private buffer: T[] = [];
  private inFlight = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private flushRequested = false;

  constructor(private readonly opts: BatcherOptions<T>) {}

  add(item: T): void {
    this.buffer.push(item);
    const excess = Math.min(this.buffer.length, this.buffer.length + this.inFlight - this.opts.maxPending);
    if (excess > 0) {
      this.buffer.splice(0, excess);
      this.opts.onDrop(excess);
    }
    if (this.buffer.length >= this.opts.maxEntries) void this.run();
    this.armTimer();
  }

  flush(): Promise<void> {
    this.clearTimer();
    this.flushRequested = true;
    return this.run();
  }

  async close(): Promise<void> {
    await this.flush();
    this.clearTimer();
  }

  private run(): Promise<void> {
    if (!this.draining) {
      this.draining = this.drain().finally(() => {
        this.draining = null;
        // A flush or a full batch may have arrived after the last loop check.
        if (this.shouldSend()) void this.run();
      });
    }
    return this.draining;
  }

  private shouldSend(): boolean {
    return this.buffer.length >= this.opts.maxEntries || (this.flushRequested && this.buffer.length > 0);
  }

  private async drain(): Promise<void> {
    while (this.shouldSend()) {
      const batch = this.takeBatch();
      this.inFlight = batch.length;
      try {
        await this.opts.send(batch);
      } catch (error) {
        try {
          this.opts.onError(error, batch);
        } catch {
          // A faulty error handler must not reject the drain: run() is fire-and-forget on the eager path.
        }
      } finally {
        this.inFlight = 0;
      }
    }
    this.flushRequested = false;
  }

  private takeBatch(): T[] {
    const batch: T[] = [];
    let bytes = 0;
    while (this.buffer.length > 0 && batch.length < this.opts.maxEntries) {
      const next = this.buffer[0] as T;
      const size = this.opts.sizeOf(next);
      if (batch.length > 0 && bytes + size > this.opts.maxBytes) break;
      batch.push(next);
      bytes += size;
      this.buffer.shift();
    }
    return batch;
  }

  private armTimer(): void {
    if (this.timer || this.buffer.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.opts.flushIntervalMs);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
