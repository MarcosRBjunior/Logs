import { describe, expect, it } from 'vitest';
import { buildFilterQuery, decodeCursor, encodeCursor } from './query-builder.js';

const from = new Date('2026-12-16T00:00:00.000Z');
const to = new Date('2026-12-16T12:00:00.000Z');

describe('buildFilterQuery', () => {
  it('[FR-06] always filters by the time range', () => {
    expect(buildFilterQuery({ from, to })).toEqual({
      bool: { filter: [{ range: { '@timestamp': { gte: from.toISOString(), lte: to.toISOString() } } }], must: [] },
    });
  });

  it('[FR-06] adds terms, trace and full-text clauses only when present', () => {
    const query = buildFilterQuery({
      from,
      to,
      text: 'checkout failed',
      levels: ['error'],
      sourceTypes: ['web'],
      sourceNames: ['url1'],
      traceId: 'abcdef0123456789',
    });
    expect(query.bool?.filter).toEqual(
      expect.arrayContaining([
        { terms: { level: ['error'] } },
        { terms: { 'source.type': ['web'] } },
        { terms: { 'source.name': ['url1'] } },
        { term: { trace_id: 'abcdef0123456789' } },
      ]),
    );
    expect(query.bool?.must).toEqual([{ simple_query_string: { query: 'checkout failed', fields: ['message'], default_operator: 'and' } }]);
  });
});

describe('cursor', () => {
  it('[FR-06] round-trips search_after values', () => {
    expect(decodeCursor(encodeCursor([1765886400000, 'abc']))).toEqual([1765886400000, 'abc']);
  });

  it.each(['not-base64-json', encodeCursor([1]), encodeCursor([{}, 'x']), encodeCursor(['x', 'y'])])('[FR-06] rejects malformed cursor %s', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(expect.objectContaining({ code: 'INVALID_QUERY' }));
  });

  it.each(['[1e999,"x"]', '[-1e999,"x"]'])('[FR-06] rejects a cursor whose sort value is not a finite number (%s)', (json) => {
    const cursor = Buffer.from(json, 'utf8').toString('base64url');
    expect(() => decodeCursor(cursor)).toThrow(expect.objectContaining({ code: 'INVALID_QUERY', message: 'cursor is invalid' }));
  });
});
