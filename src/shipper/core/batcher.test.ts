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

  it('[FR-11] keeps draining when onError itself throws, without an unhandled rejection', async () => {
    const sent: string[][] = [];
    let calls = 0;
    const batcher = new Batcher<string>({
      maxEntries: 1,
      maxBytes: 1_000,
      maxPending: 100,
      flushIntervalMs: 1_000,
      sizeOf: (item) => item.length,
      send: async (batch) => {
        calls += 1;
        if (calls === 1) throw new Error('refused');
        sent.push(batch);
      },
      onError: () => {
        throw new Error('logger exploded');
      },
      onDrop: () => {},
    });
    batcher.add('a'); // eager send through the fire-and-forget path
    batcher.add('b');
    await vi.advanceTimersByTimeAsync(0);
    await expect(batcher.close()).resolves.toBeUndefined();
    expect(sent).toEqual([['b']]);
  });

  it('[FR-11] counts the in-flight batch toward maxPending', async () => {
    let release: () => void = () => {};
    const sent: string[][] = [];
    const dropped: number[] = [];
    const batcher = new Batcher<string>({
      maxEntries: 2,
      maxBytes: 1_000,
      maxPending: 3,
      flushIntervalMs: 1_000,
      sizeOf: (item) => item.length,
      send: (batch) =>
        new Promise<void>((resolve) => {
          sent.push(batch);
          release = resolve;
        }),
      onError: () => {},
      onDrop: (count) => dropped.push(count),
    });
    batcher.add('a');
    batcher.add('b'); // full: [a, b] goes in flight
    await vi.advanceTimersByTimeAsync(0);
    batcher.add('c');
    expect(dropped).toEqual([]);
    batcher.add('d'); // 2 in flight + 2 buffered > 3: the oldest buffered entry goes
    expect(dropped).toEqual([1]);
    release();
    const closing = batcher.close();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await closing;
    expect(sent).toEqual([['a', 'b'], ['d']]);
  });

  it('[FR-11] a flush requested during an in-flight send also sends what arrived meanwhile', async () => {
    let release: () => void = () => {};
    const sent: string[][] = [];
    const batcher = new Batcher<string>({
      maxEntries: 10,
      maxBytes: 1_000,
      maxPending: 100,
      flushIntervalMs: 1_000,
      sizeOf: (item) => item.length,
      send: (batch) =>
        new Promise<void>((resolve) => {
          sent.push(batch);
          release = resolve;
        }),
      onError: () => {},
      onDrop: () => {},
    });
    batcher.add('a');
    const first = batcher.flush(); // [a] in flight
    await vi.advanceTimersByTimeAsync(0);
    batcher.add('b');
    const second = batcher.flush(); // requested while [a] is still in flight
    release();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await Promise.all([first, second]);
    expect(sent).toEqual([['a'], ['b']]);
  });
});
