import { afterEach, describe, expect, it, vi } from 'vitest';
import { Delivery } from '../core/delivery.js';
import type { ShipperEntry } from '../core/types.js';
import { AggregatorSink } from './aggregator-sink.js';

const entry = (n: number): ShipperEntry => ({ level: 'info', source: { type: 'web', name: 'api' }, message: `m${n}` });

/** Real AggregatorSink → withRetry → Batcher, with only fetch scripted. */
function chain(responses: (() => Response)[]) {
  const bodies: unknown[] = [];
  const logs: { level: string; msg: string; obj: Record<string, unknown> }[] = [];
  const log = (level: string) => (obj: object, msg: string) => void logs.push({ level, msg, obj: obj as Record<string, unknown> });
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const next = responses.shift();
    if (!next) throw new Error('no scripted response left');
    return next();
  }) as unknown as typeof fetch;
  const delivery = new Delivery({
    sink: new AggregatorSink({ baseUrl: 'http://app:3000', apiKey: 'key-0123456789abcdef', fetchImpl }),
    limits: { maxEntries: 2, maxBytes: 4_000_000, maxPending: 100, flushIntervalMs: 1_000 },
    sizeOf: () => 10,
    backoff: { baseDelayMs: 1_000, maxDelayMs: 30_000 },
    shutdownDeadlineMs: 8_000,
    logger: { info: log('info'), warn: log('warn'), error: log('error') },
  });
  return { delivery, bodies, logs };
}

const accepted = (body: object) => () => new Response(JSON.stringify(body), { status: 202 });

describe('delivery chain (sink → retry → batcher)', () => {
  afterEach(() => vi.useRealTimers());

  it('[FR-11] retries a 503 and a 429 with backoff and then delivers the same batch', async () => {
    vi.useFakeTimers();
    const { delivery, bodies, logs } = chain([
      () => new Response('down', { status: 503 }),
      () => new Response('slow down', { status: 429 }),
      accepted({ accepted: 2, rejected: [], indexing: 'queued' }),
    ]);
    delivery.add(entry(1));
    delivery.add(entry(2)); // full batch: sent at once
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000); // first backoff
    expect(bodies).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_000); // doubled backoff
    expect(bodies).toEqual([1, 2, 3].map(() => ({ entries: [entry(1), entry(2)] })));
    expect(logs.filter((l) => l.msg.includes('retrying')).map((l) => l.obj.delayMs)).toEqual([1_000, 2_000]);
    await expect(delivery.shutdown()).resolves.toBe(0);
  });

  it('[FR-11] reports entries rejected in a 202 and still counts the batch as delivered', async () => {
    vi.useFakeTimers();
    const rejected = [{ index: 1, errors: [{ field: 'message', code: 'MESSAGE_REQUIRED', message: 'message is required' }] }];
    const { delivery, logs } = chain([accepted({ accepted: 1, rejected, indexing: 'queued' })]);
    delivery.add(entry(1));
    delivery.add(entry(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(logs).toContainEqual({ level: 'warn', msg: 'entries rejected by the aggregator', obj: { rejected: 1, sample: rejected[0] } });
    await expect(delivery.shutdown()).resolves.toBe(0);
  });

  it('[FR-11] treats a 202 without rejected[] as fully delivered, without logging a dropped batch', async () => {
    vi.useFakeTimers();
    const { delivery, logs } = chain([accepted({ accepted: 2, indexing: 'queued' })]);
    delivery.add(entry(1));
    delivery.add(entry(2));
    await vi.advanceTimersByTimeAsync(0);
    await expect(delivery.shutdown()).resolves.toBe(0);
    expect(logs.filter((l) => l.level !== 'info')).toEqual([]);
  });

  it('[FR-11] drops a 400 batch once, logs it, and keeps delivering later batches', async () => {
    vi.useFakeTimers();
    const { delivery, bodies, logs } = chain([
      () => new Response('{"error":{"code":"INVALID_REQUEST","message":"x"}}', { status: 400 }),
      accepted({ accepted: 2, rejected: [], indexing: 'queued' }),
    ]);
    [1, 2, 3, 4].forEach((n) => delivery.add(entry(n)));
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies).toHaveLength(2);
    expect(logs.filter((l) => l.msg === 'batch dropped')).toHaveLength(1);
    await expect(delivery.shutdown()).resolves.toBe(0);
  });
});
