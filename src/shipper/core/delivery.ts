import { Batcher, type BatcherOptions } from './batcher.js';
import { RetryableError, withRetry } from './retry.js';
import type { ShipperLogger } from './shipper-service.js';
import type { ShipperEntry } from './types.js';

export interface SinkPort {
  send(batch: readonly ShipperEntry[]): Promise<{ readonly rejected: readonly unknown[] }>;
}

export interface DeliveryOptions {
  readonly sink: SinkPort;
  readonly limits: Pick<BatcherOptions<ShipperEntry>, 'maxEntries' | 'maxBytes' | 'maxPending' | 'flushIntervalMs'>;
  readonly sizeOf: (entry: ShipperEntry) => number;
  readonly backoff: { readonly baseDelayMs: number; readonly maxDelayMs: number };
  /** Overall budget for the final flush; must stay under the container stop grace period. */
  readonly shutdownDeadlineMs: number;
  readonly logger: ShipperLogger;
}

/** Batching + retry + a bounded shutdown flush. Nothing is dropped without being counted and logged. */
export class Delivery {
  private readonly batcher: Batcher<ShipperEntry>;
  private readonly stopRetries = new AbortController();
  private added = 0;
  private delivered = 0;
  private overflowed = 0;
  private refused = 0;

  constructor(private readonly opts: DeliveryOptions) {
    const { logger } = opts;
    this.batcher = new Batcher<ShipperEntry>({
      ...opts.limits,
      sizeOf: opts.sizeOf,
      send: async (batch) => {
        const result = await withRetry(() => opts.sink.send(batch), {
          ...opts.backoff,
          signal: this.stopRetries.signal,
          shouldStop: () => this.stopRetries.signal.aborted,
          onRetry: (err, delayMs) => logger.warn({ err, delayMs, size: batch.length }, 'aggregator unavailable, retrying'),
        });
        this.delivered += batch.length;
        if (result.rejected.length > 0) {
          logger.warn({ rejected: result.rejected.length, sample: result.rejected[0] }, 'entries rejected by the aggregator');
        }
      },
      onError: (err, batch) => {
        // A retryable failure only escapes withRetry at shutdown: those entries are reported as undelivered there.
        // Anything else is a final refusal (4xx), already logged here and not counted a second time.
        if (!(err instanceof RetryableError)) this.refused += batch.length;
        logger.error({ err, size: batch.length }, 'batch dropped');
      },
      onDrop: (count) => {
        this.overflowed += count;
        logger.error({ count }, 'pending buffer full, oldest entries dropped');
      },
    });
  }

  add(entry: ShipperEntry): void {
    this.added += 1;
    this.batcher.add(entry);
  }

  /**
   * Wakes any backoff sleep, gives every pending batch (the interrupted one included) a final attempt, and gives up
   * at the deadline. Returns how many entries were not delivered; that count is logged.
   */
  async shutdown(): Promise<number> {
    this.stopRetries.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.opts.shutdownDeadlineMs);
    });
    await Promise.race([this.batcher.close(), deadline]);
    clearTimeout(timer);
    const undelivered = this.added - this.delivered - this.overflowed - this.refused;
    if (undelivered > 0) this.opts.logger.error({ undelivered }, 'shutdown finished with undelivered entries');
    else this.opts.logger.info({}, 'all pending entries delivered');
    return undelivered;
  }
}
