import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BATCH_BYTES, RETRY_BACKOFF, batchLimits, entrySizeBytes, loadShipperConfig } from './config.js';
import { Batcher } from './core/batcher.js';
import { RetryableError, withRetry } from './core/retry.js';

const base = { AGGREGATOR_URL: 'http://app:3000', AGGREGATOR_API_KEY: 'dev-key-change-me-0001' };

describe('loadShipperConfig', () => {
  it('[FR-11] applies defaults', () => {
    expect(loadShipperConfig(base)).toEqual({
      ...base,
      DOCKER_SOCKET: '/var/run/docker.sock',
      POLL_INTERVAL_MS: 5000,
      BATCH_MAX_ENTRIES: 500,
      FLUSH_INTERVAL_MS: 1000,
      MAX_PENDING: 50000,
      LOG_LEVEL: 'info',
    });
  });

  it('[FR-11] fails fast without the aggregator URL or with a batch above the API limit', () => {
    expect(() => loadShipperConfig({ AGGREGATOR_API_KEY: 'dev-key-change-me-0001' })).toThrow(/Invalid shipper configuration/);
    expect(() => loadShipperConfig({ ...base, BATCH_MAX_ENTRIES: '1001' })).toThrow(/Invalid shipper configuration/);
  });

  it('[FR-11] requires MAX_PENDING to hold two full batches: 999 fails, 1000 passes for batches of 500', () => {
    expect(() => loadShipperConfig({ ...base, BATCH_MAX_ENTRIES: '500', MAX_PENDING: '999' })).toThrow(
      /^Invalid shipper configuration: MAX_PENDING: must be at least 2 × BATCH_MAX_ENTRIES \(1000\)$/,
    );
    expect(loadShipperConfig({ ...base, BATCH_MAX_ENTRIES: '500', MAX_PENDING: '1000' }).MAX_PENDING).toBe(1000);
  });

  it('[FR-11] requires an http(s) aggregator URL', () => {
    expect(() => loadShipperConfig({ ...base, AGGREGATOR_URL: 'app:3000' })).toThrow(/^Invalid shipper configuration: AGGREGATOR_URL: /);
  });
});

describe('FR-11 delivery wiring', () => {
  afterEach(() => vi.useRealTimers());

  it('[FR-11] derives the batching limits from the default configuration', () => {
    expect(batchLimits(loadShipperConfig(base))).toEqual({
      maxEntries: 500,
      maxBytes: MAX_BATCH_BYTES,
      maxPending: 50_000,
      flushIntervalMs: 1000,
    });
    expect(MAX_BATCH_BYTES).toBeLessThan(4 * 1024 * 1024);
    expect(batchLimits(loadShipperConfig({ ...base, BATCH_MAX_ENTRIES: '10', MAX_PENDING: '20', FLUSH_INTERVAL_MS: '50' }))).toMatchObject({
      maxEntries: 10,
      maxPending: 20,
      flushIntervalMs: 50,
    });
  });

  it('[FR-11] measures entries in serialized UTF-8 bytes, not characters', () => {
    const entry = { message: 'café' };
    expect(entrySizeBytes(entry)).toBe(Buffer.byteLength('{"message":"café"}'));
    expect(entrySizeBytes(entry)).toBeGreaterThan(JSON.stringify(entry).length);
  });

  it('[FR-11] retries with a 1 s to 30 s exponential backoff', async () => {
    const delays: number[] = [];
    let attempts = 0;
    await withRetry(
      async () => {
        if (++attempts <= 8) throw new RetryableError('down');
      },
      { ...RETRY_BACKOFF, sleep: async (ms) => void delays.push(ms) },
    );
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it('[FR-11] sends a full batch at once and a partial batch only on the 1 s timer', async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const batcher = new Batcher<number>({
      ...batchLimits(loadShipperConfig(base)),
      sizeOf: entrySizeBytes,
      send: async (batch) => void sent.push(batch.length),
      onError: () => {},
      onDrop: () => {},
    });
    for (let i = 0; i < 499; i++) batcher.add(i);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toEqual([]);
    batcher.add(499);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([500]);
    await vi.advanceTimersByTimeAsync(1000); // let the timer armed by the first entry expire
    batcher.add(500);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toEqual([500]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([500, 1]);
    await batcher.close();
  });
});
