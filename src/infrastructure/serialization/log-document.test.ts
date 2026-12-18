import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { CorruptLogDocumentError, fromLogDocument, toLogDocument, toLogView } from './log-document.js';

const entry = aLogEntry({
  id: 'abc',
  timestamp: '2026-12-16T11:59:00.000Z',
  level: 'error',
  message: 'GET /checkout 500',
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  attributes: { status: 500 },
});

describe('log document', () => {
  it('[FR-04] serializes to the canonical snake_case document', () => {
    expect(toLogDocument(entry)).toEqual({
      '@timestamp': '2026-12-16T11:59:00.000Z',
      log_id: 'abc',
      received_at: '2026-12-16T12:00:00.000Z',
      level: 'error',
      source: { type: 'web', name: 'url1' },
      message: 'GET /checkout 500',
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      attributes: { status: 500 },
      truncated: false,
    });
  });

  it('[FR-08] round-trips through JSON back to an equal entry', () => {
    const doc = JSON.parse(JSON.stringify(toLogDocument(entry)));
    expect(fromLogDocument(doc).toProps()).toEqual(entry.toProps());
  });

  it('[FR-06] maps a document to the public LogView', () => {
    expect(toLogView(toLogDocument(entry))).toEqual({
      id: 'abc',
      timestamp: '2026-12-16T11:59:00.000Z',
      receivedAt: '2026-12-16T12:00:00.000Z',
      level: 'error',
      source: { type: 'web', name: 'url1' },
      message: 'GET /checkout 500',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      attributes: { status: 500 },
      truncated: false,
    });
  });

  it('[FR-08] tolerates a stored document without the optional trace_id, attributes and truncated fields', () => {
    const { trace_id: _t, attributes: _a, truncated: _f, ...rest } = toLogDocument(entry);
    expect(fromLogDocument(rest).toProps()).toMatchObject({ traceId: null, attributes: {}, truncated: false });
    expect(toLogView(rest)).toMatchObject({ traceId: null, attributes: {}, truncated: false });
  });

  const valid = () => JSON.parse(JSON.stringify(toLogDocument(entry))) as Record<string, unknown>;
  it.each<[string, (doc: Record<string, unknown>) => unknown]>([
    ['a non-object document', () => 'oops'],
    ['a missing log_id', ({ log_id: _, ...doc }) => doc],
    ['an empty log_id', (doc) => ({ ...doc, log_id: '' })],
    ['an unparsable @timestamp', (doc) => ({ ...doc, '@timestamp': 'yesterday' })],
    ['a non-ISO @timestamp that Date still parses', (doc) => ({ ...doc, '@timestamp': '12/16/2026' })],
    ['a bare number as received_at', (doc) => ({ ...doc, received_at: '1' })],
    ['a missing received_at', ({ received_at: _, ...doc }) => doc],
    ['an unknown level', (doc) => ({ ...doc, level: 'loud' })],
    ['a missing source', ({ source: _, ...doc }) => doc],
    ['an unknown source type', (doc) => ({ ...doc, source: { type: 'queue', name: 'url1' } })],
    ['a non-string source name', (doc) => ({ ...doc, source: { type: 'web', name: 7 } })],
    ['a non-string message', (doc) => ({ ...doc, message: null })],
    ['a non-string trace_id', (doc) => ({ ...doc, trace_id: 42 })],
    ['array attributes', (doc) => ({ ...doc, attributes: ['a'] })],
    ['a non-boolean truncated', (doc) => ({ ...doc, truncated: 'no' })],
  ])('[FR-08] refuses to decode a corrupt document with %s', (_label, corrupt) => {
    const doc = corrupt(valid());
    expect(() => fromLogDocument(doc)).toThrow(CorruptLogDocumentError);
    expect(() => toLogView(doc)).toThrow(CorruptLogDocumentError);
  });

  it('[FR-08] names the document and the offending field in the error', () => {
    expect(() => fromLogDocument({ ...valid(), received_at: 'never' })).toThrow('log document abc: received_at must be an ISO-8601 date-time');
  });
});
