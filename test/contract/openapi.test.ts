import { describe, expect, it } from 'vitest';
import { assertMatchesSchema } from './openapi.js';

describe('openapi contract validator', () => {
  it('[FR-01] accepts a valid IngestResult', () => {
    expect(() =>
      assertMatchesSchema('IngestResult', {
        accepted: 1,
        rejected: [{ index: 0, errors: [{ field: 'message', code: 'MESSAGE_REQUIRED', message: 'x' }] }],
        indexing: 'queued',
      }),
    ).not.toThrow();
  });

  it('rejects payloads with undeclared fields', () => {
    expect(() => assertMatchesSchema('IngestResult', { accepted: 1, rejected: [], indexing: 'queued', extra: true })).toThrow(
      /does not match IngestResult/,
    );
  });

  it('[FR-06] validates string formats, so a LogView timestamp must be an RFC 3339 date-time', () => {
    const view = {
      id: 'a',
      timestamp: '2026-12-16T12:00:00.000Z',
      receivedAt: '2026-12-16T12:00:00.000Z',
      level: 'info',
      source: { type: 'web', name: 'url1' },
      message: 'm',
      traceId: null,
      attributes: {},
      truncated: false,
    };
    expect(() => assertMatchesSchema('LogView', view)).not.toThrow();
    expect(() => assertMatchesSchema('LogView', { ...view, timestamp: 'yesterday' })).toThrow(/must match format "date-time"/);
    expect(() => assertMatchesSchema('LogView', { ...view, receivedAt: '2026-12-16 12:00' })).toThrow(/must match format "date-time"/);
  });

  it('[FR-08] accepts a ReindexResult with or without skipped, and rejects a negative count', () => {
    expect(() => assertMatchesSchema('ReindexResult', { republished: 3 })).not.toThrow();
    expect(() => assertMatchesSchema('ReindexResult', { republished: 3, skipped: 2 })).not.toThrow();
    expect(() => assertMatchesSchema('ReindexResult', { republished: 3, skipped: -1 })).toThrow(/does not match ReindexResult/);
  });

  it('fails loudly for unknown schema names', () => {
    expect(() => assertMatchesSchema('Nope', {})).toThrow(/not found/);
  });
});
