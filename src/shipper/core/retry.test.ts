import { describe, expect, it, vi } from 'vitest';
import { RetryableError, withRetry } from './retry.js';

describe('withRetry', () => {
  it('[FR-11] retries retryable errors with exponential backoff capped at maxDelayMs', async () => {
    const delays: number[] = [];
    let attempts = 0;
    const result = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 6) throw new RetryableError('503');
        return 'ok';
      },
      { baseDelayMs: 1_000, maxDelayMs: 8_000, sleep: async (ms) => void delays.push(ms) },
    );
    expect(result).toBe('ok');
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
  });

  it('[FR-11] rethrows non-retryable errors immediately', async () => {
    await expect(withRetry(async () => Promise.reject(new Error('400')), { baseDelayMs: 1, maxDelayMs: 1 })).rejects.toThrow('400');
  });

  it('[FR-11] stops retrying when shouldStop says so', async () => {
    await expect(
      withRetry(async () => Promise.reject(new RetryableError('503')), { baseDelayMs: 1, maxDelayMs: 1, shouldStop: () => true }),
    ).rejects.toThrow('503');
  });

  it('[FR-11] wakes the backoff sleep when the signal aborts, then makes one last attempt', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let attempts = 0;
    const promise = withRetry(
      async () => {
        attempts += 1;
        throw new RetryableError('503');
      },
      { baseDelayMs: 30_000, maxDelayMs: 30_000, signal: controller.signal, shouldStop: () => controller.signal.aborted },
    );
    const settled = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(2);
    await expect(settled).resolves.toBeInstanceOf(RetryableError);
    vi.useRealTimers();
  });
});
