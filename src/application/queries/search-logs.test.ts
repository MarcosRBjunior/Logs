import { describe, expect, it } from 'vitest';
import { FixedClock, StubLogReadModel } from '../../../test/fakes/ports.js';
import { type SearchLogsQuery, SearchLogsHandler } from './search-logs.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');

function setup() {
  const readModel = new StubLogReadModel();
  return { readModel, handler: new SearchLogsHandler({ readModel, clock: new FixedClock(NOW) }) };
}

describe('SearchLogsHandler', () => {
  it('[FR-06] defaults to the last 24 hours, 50 items and no filters', async () => {
    const { handler, readModel } = setup();
    await handler.execute({});
    expect(readModel.lastSearch).toEqual({
      text: null,
      levels: [],
      sourceTypes: [],
      sourceNames: [],
      traceId: null,
      from: new Date('2026-12-15T12:00:00.000Z'),
      to: NOW,
      size: 50,
      cursor: null,
    });
  });

  it('[FR-06] normalizes and deduplicates filters', async () => {
    const { handler, readModel } = setup();
    await handler.execute({
      text: '  checkout ',
      levels: ['ERROR', 'warning', 'error'],
      sourceTypes: ['Web'],
      sourceNames: [' URL1 ', ''],
      traceId: 'ABCDEF0123456789',
      from: '2026-12-16T00:00:00Z',
      to: '2026-12-16T06:00:00Z',
      size: 10,
      cursor: 'abc',
    });
    expect(readModel.lastSearch).toEqual({
      text: 'checkout',
      levels: ['error', 'warn'],
      sourceTypes: ['web'],
      sourceNames: ['url1'],
      traceId: 'abcdef0123456789',
      from: new Date('2026-12-16T00:00:00Z'),
      to: new Date('2026-12-16T06:00:00Z'),
      size: 10,
      cursor: 'abc',
    });
  });

  it.each<[string, SearchLogsQuery]>([
    ['unknown level', { levels: ['loud'] }],
    ['unknown source type', { sourceTypes: ['queue'] }],
    ['unparseable from', { from: 'yesterday' }],
    ['from after to', { from: '2026-12-16T10:00:00Z', to: '2026-12-16T09:00:00Z' }],
    ['window above 31 days', { from: '2026-10-01T00:00:00Z' }],
    ['size 0', { size: 0 }],
    ['size 201', { size: 201 }],
    ['fractional size', { size: 1.5 }],
    ['text above 512 chars', { text: 'x'.repeat(513) }],
  ])('[FR-06] rejects %s with INVALID_QUERY', async (_label, query) => {
    await expect(setup().handler.execute(query)).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('[FR-06] returns the read model page as-is', async () => {
    const { handler, readModel } = setup();
    readModel.page = { items: [], nextCursor: 'next' };
    expect(await handler.execute({})).toEqual({ items: [], nextCursor: 'next' });
  });
});
