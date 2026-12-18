import { afterEach, describe, expect, it, vi } from 'vitest';
import { Delivery, type DeliveryOptions } from './delivery.js';
import { RetryableError } from './retry.js';
import type { ShipperEntry } from './types.js';

const entry = (n: number): ShipperEntry => ({ level: 'info', source: { type: 'web', name: 'api' }, message: `m${n}` });

function setup(send: (batch: readonly ShipperEntry[]) => Promise<{ rejected: readonly unknown[] }>, extra: Partial<DeliveryOptions> = {}) {
  const calls: number[] = [];
  const logs: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const log = (level: string) => (obj: object, msg: string) => void logs.push({ level, obj: obj as Record<string, unknown>, msg });
  const delivery = new Delivery({
    sink: {
      send: (batch) => {
        calls.push(batch.length);
        return send(batch);
      },
    },
    limits: { maxEntries: 500, maxBytes: 4_000_000, maxPending: 50_000, flushIntervalMs: 1000 },
    sizeOf: () => 100,
    backoff: { baseDelayMs: 30_000, maxDelayMs: 30_000 },
    shutdownDeadlineMs: 8000,
    logger: { info: log('info'), warn: log('warn'), error: log('error') },
    ...extra,
  });
  return { delivery, calls, logs };
}

const down = async (): Promise<never> => {
  throw new RetryableError('503');
};

describe('Delivery shutdown', () => {
  afterEach(() => vi.useRealTimers());

  it('[FR-11] stop during a long backoff returns promptly and makes a final attempt', async () => {
    vi.useFakeTimers();
    const { delivery, calls } = setup(down);
    delivery.add(entry(1));
    await vi.advanceTimersByTimeAsync(1000); // interval flush, first attempt fails, 30 s sleep starts
    expect(calls).toEqual([1]);
    let undelivered: number | undefined;
    void delivery.shutdown().then((n) => (undelivered = n));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([1, 1]);
    expect(undelivered).toBe(1);
  });

  it('[FR-11] stop with a healthy sink delivers every pending entry', async () => {
    vi.useFakeTimers();
    const { delivery, calls } = setup(async () => ({ rejected: [] }));
    for (let i = 0; i < 3; i++) delivery.add(entry(i));
    await expect(delivery.shutdown()).resolves.toBe(0);
    expect(calls).toEqual([3]);
  });

  it('[FR-11] stop with a failing sink logs the undelivered count and resolves before the deadline', async () => {
    vi.useFakeTimers();
    const { delivery, logs } = setup(down);
    delivery.add(entry(1));
    delivery.add(entry(2));
    const started = Date.now();
    await expect(delivery.shutdown()).resolves.toBe(2);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(logs.find((l) => l.level === 'error' && l.msg.includes('undelivered'))?.obj).toMatchObject({ undelivered: 2 });
  });

  it('[FR-11] stop gives up at the deadline when the sink hangs and reports what is left', async () => {
    vi.useFakeTimers();
    const { delivery, logs } = setup(() => new Promise(() => {}));
    delivery.add(entry(1));
    let undelivered: number | undefined;
    void delivery.shutdown().then((n) => (undelivered = n));
    await vi.advanceTimersByTimeAsync(7999);
    expect(undelivered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(undelivered).toBe(1);
    expect(logs.some((l) => l.level === 'error' && (l.obj as { undelivered?: number }).undelivered === 1)).toBe(true);
  });

  it('[FR-11] counts delivered entries and warns about entries rejected by the aggregator', async () => {
    vi.useFakeTimers();
    const { delivery, logs } = setup(async () => ({ rejected: [{ index: 0 }] }));
    delivery.add(entry(1));
    await expect(delivery.shutdown()).resolves.toBe(0);
    expect(logs.some((l) => l.level === 'warn' && l.msg.includes('rejected'))).toBe(true);
  });

  it('[FR-11] does not count a batch the aggregator refused (4xx) again as undelivered at shutdown', async () => {
    vi.useFakeTimers();
    const { delivery, logs } = setup(async () => {
      throw new Error('aggregator rejected the batch (400)');
    });
    delivery.add(entry(1));
    delivery.add(entry(2));
    await vi.advanceTimersByTimeAsync(1000); // interval flush: the batch is refused and dropped through onError
    expect(logs.filter((l) => l.msg === 'batch dropped')).toHaveLength(1);
    await expect(delivery.shutdown()).resolves.toBe(0);
    expect(logs.some((l) => l.msg.includes('undelivered'))).toBe(false);
  });
});
