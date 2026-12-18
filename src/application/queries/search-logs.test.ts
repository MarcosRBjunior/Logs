import { describe, expect, it } from 'vitest';
import { FixedClock, StubLogReadModel } from '../../../test/fakes/ports.js';
import { ApplicationError } from '../errors.js';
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
    ['a bare number as from', { from: '1' }],
    ['a locale date as from', { from: '12/01/2026' }],
    ['an ISO date without a zone as to', { to: '2026-12-16T10:00:00' }],
    ['an impossible calendar date as from', { from: '2026-02-31T00:00:00Z' }],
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

  it('[FR-06] maps a read model failure to READ_MODEL_UNAVAILABLE', async () => {
    const { handler, readModel } = setup();
    readModel.failWith = new Error('connect ECONNREFUSED 127.0.0.1:9200');
    await expect(handler.execute({})).rejects.toMatchObject({ code: 'READ_MODEL_UNAVAILABLE' });
  });

  it('[FR-06] keeps an INVALID_QUERY raised by the read model (bad cursor) as is', async () => {
    const { handler, readModel } = setup();
    readModel.failWith = new ApplicationError('INVALID_QUERY', 'cursor is invalid');
    await expect(handler.execute({ cursor: 'garbage' })).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });
});
