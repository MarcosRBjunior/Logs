import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Batcher } from './batcher.js';

function setup(overrides: { maxEntries?: number; maxBytes?: number; maxPending?: number; failWith?: Error } = {}) {
  const sent: string[][] = [];
  const dropped: number[] = [];
  const errors: string[][] = [];
  const batcher = new Batcher<string>({
    maxEntries: overrides.maxEntries ?? 3,
    maxBytes: overrides.maxBytes ?? 1_000,
    maxPending: overrides.maxPending ?? 100,
    flushIntervalMs: 1_000,
    sizeOf: (item) => item.length,
    send: async (batch) => {
      if (overrides.failWith) throw overrides.failWith;
      sent.push(batch);
    },
    onError: (_error, batch) => errors.push(batch),
    onDrop: (count) => dropped.push(count),
  });
  return { batcher, sent, dropped, errors };
}

describe('Batcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('[FR-11] sends immediately when the batch reaches maxEntries', async () => {
    const { batcher, sent } = setup();
    ['a', 'b', 'c', 'd'].forEach((x) => batcher.add(x));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([['a', 'b', 'c']]);
  });

  it('[FR-11] flushes leftovers after flushIntervalMs', async () => {
    const { batcher, sent } = setup();
    batcher.add('a');
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([['a']]);
  });

  it('[FR-11] splits batches by size in bytes', async () => {
    const { batcher, sent } = setup({ maxEntries: 10, maxBytes: 5 });
    ['aaa', 'bbb', 'c'].forEach((x) => batcher.add(x));
    await batcher.flush();
    expect(sent).toEqual([['aaa'], ['bbb', 'c']]);
  });

  it('[FR-11] drops the oldest pending entries beyond maxPending and reports the count', async () => {
    const { batcher, sent, dropped } = setup({ maxEntries: 10, maxPending: 2 });
    ['a', 'b', 'c'].forEach((x) => batcher.add(x));
    await batcher.close();
    expect(dropped).toEqual([1]);
    expect(sent).toEqual([['b', 'c']]);
  });

  it('[FR-11] reports a failed batch through onError and keeps going', async () => {
    const { batcher, errors } = setup({ failWith: new Error('400') });
    batcher.add('a');
    await expect(batcher.close()).resolves.toBeUndefined();
    expect(errors).toEqual([['a']]);
  });
});
