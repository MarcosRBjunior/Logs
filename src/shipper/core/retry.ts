export class RetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RetryableError';
  }
}

export interface RetryOptions {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onRetry?: (error: unknown, delayMs: number) => void;
  readonly shouldStop?: () => boolean;
  /** Wakes the backoff sleep early; the loop then makes one more attempt (shouldStop decides if it is the last). */
  readonly signal?: AbortSignal;
}

const abortableSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => abortableSleep(ms, opts.signal));
  let delay = opts.baseDelayMs;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof RetryableError) || opts.shouldStop?.()) throw error;
      opts.onRetry?.(error, delay);
      await sleep(delay);
      delay = Math.min(delay * 2, opts.maxDelayMs);
    }
  }
}
