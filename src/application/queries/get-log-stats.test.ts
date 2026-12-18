import { describe, expect, it } from 'vitest';
import { emptyCounts, FixedClock, StubLogReadModel } from '../../../test/fakes/ports.js';
import { GetLogStatsHandler } from './get-log-stats.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');

function setup() {
  const readModel = new StubLogReadModel();
  return { readModel, handler: new GetLogStatsHandler({ readModel, clock: new FixedClock(NOW) }) };
}

describe('GetLogStatsHandler', () => {
  it('[FR-07] defaults to 1h buckets over the last 24 hours', async () => {
    const { handler, readModel } = setup();
    await handler.execute({ sourceNames: ['DB1'] });
    expect(readModel.lastCounts).toEqual({ from: new Date('2026-12-15T12:00:00.000Z'), to: NOW, interval: '1h', sourceNames: ['db1'] });
  });

  it('[FR-07] computes errorRate from error + fatal over total', async () => {
    const { handler, readModel } = setup();
    readModel.countsResult = {
      ...emptyCounts(),
      total: 8,
      byLevel: { trace: 0, debug: 0, info: 4, warn: 2, error: 1, fatal: 1 },
      bySource: [{ name: 'url1', count: 8 }],
    };
    const stats = await handler.execute({});
    expect(stats.errorRate).toBe(0.25);
    expect(stats.total).toBe(8);
    expect(stats.bySource).toEqual([{ name: 'url1', count: 8 }]);
  });

  it('[FR-07] reports errorRate 0 when there are no logs', async () => {
    expect((await setup().handler.execute({})).errorRate).toBe(0);
  });

  it('[FR-07] rejects an unknown interval', async () => {
    await expect(setup().handler.execute({ interval: '2h' })).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('[FR-07] accepts exactly 1440 buckets and rejects more', async () => {
    const { handler } = setup();
    await expect(handler.execute({ interval: '1m', from: '2026-12-15T12:00:00Z' })).resolves.toBeDefined();
    await expect(handler.execute({ interval: '1m', from: '2026-12-14T12:00:00Z' })).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('[FR-07] maps a read model failure to READ_MODEL_UNAVAILABLE', async () => {
    const { handler, readModel } = setup();
    readModel.failWith = new Error('es down');
    await expect(handler.execute({})).rejects.toMatchObject({ code: 'READ_MODEL_UNAVAILABLE' });
  });

  it.each(['1', '12/01/2026'])('[FR-07] rejects a non-ISO-8601 from "%s"', async (from) => {
    await expect(setup().handler.execute({ from })).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });
});
