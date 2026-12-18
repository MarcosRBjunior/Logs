import { describe, expect, it } from 'vitest';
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
});
