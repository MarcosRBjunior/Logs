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

  it('fails loudly for unknown schema names', () => {
    expect(() => assertMatchesSchema('Nope', {})).toThrow(/not found/);
  });
});
