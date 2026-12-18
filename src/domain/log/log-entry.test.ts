import { describe, expect, it } from 'vitest';
import { LogEntry, MAX_ATTRIBUTE_KEY_LENGTH, MAX_ATTRIBUTES, MAX_MESSAGE_BYTES, type RawLogInput } from './log-entry.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');
const VALID: RawLogInput = { message: 'GET /checkout 500', source: { type: 'web', name: 'url1' } };

function propsOf(raw: RawLogInput) {
  const result = LogEntry.create(raw, { id: 'id-1', now: NOW });
  if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  return result.value.toProps();
}

function errorsOf(raw: RawLogInput) {
  const result = LogEntry.create(raw, { id: 'id-1', now: NOW });
  if (result.ok) throw new Error('expected validation failure');
  return result.error;
}

describe('LogEntry.create', () => {
  it('[FR-02] applies defaults: level info, timestamp = receivedAt, no trace, no attributes', () => {
    expect(propsOf(VALID)).toEqual({
      id: 'id-1',
      timestamp: NOW,
      receivedAt: NOW,
      level: 'info',
      source: { type: 'web', name: 'url1' },
      message: 'GET /checkout 500',
      traceId: null,
      attributes: {},
      truncated: false,
    });
  });

  it('[FR-02] keeps a past timestamp and normalizes the level alias', () => {
    const props = propsOf({ ...VALID, timestamp: '2026-12-16T11:59:00.000Z', level: 'WARNING' });
    expect(props.timestamp).toEqual(new Date('2026-12-16T11:59:00.000Z'));
    expect(props.level).toBe('warn');
  });

  it('[FR-02] tolerates up to 5 minutes of clock skew and rejects beyond it', () => {
    expect(propsOf({ ...VALID, timestamp: '2026-12-16T12:05:00.000Z' }).timestamp).toEqual(new Date('2026-12-16T12:05:00.000Z'));
    expect(errorsOf({ ...VALID, timestamp: '2026-12-16T12:05:00.001Z' })).toEqual([
      expect.objectContaining({ field: 'timestamp', code: 'TIMESTAMP_IN_FUTURE' }),
    ]);
  });

  it.each<[unknown]>([['not a date'], [''], [1734350400000]])('[FR-02] rejects unparseable timestamp %p', (timestamp) => {
    expect(errorsOf({ ...VALID, timestamp })).toEqual([expect.objectContaining({ field: 'timestamp', code: 'INVALID_TIMESTAMP' })]);
  });

  it.each<[unknown]>([[''], ['   '], [42], [undefined]])('[FR-02] requires a non-empty string message (%p)', (message) => {
    expect(errorsOf({ ...VALID, message })).toEqual([expect.objectContaining({ field: 'message', code: 'MESSAGE_REQUIRED' })]);
  });

  it('[FR-02] truncates messages above 32 KiB without leaving a broken multi-byte character', () => {
    const message = 'a' + 'é'.repeat(MAX_MESSAGE_BYTES); // odd byte boundary forces a split inside "é"
    const props = propsOf({ ...VALID, message });
    expect(props.truncated).toBe(true);
    expect(new TextEncoder().encode(props.message).byteLength).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
    expect(props.message).not.toContain('\uFFFD');
    expect(props.message.startsWith('aé')).toBe(true);
  });

  it('[FR-02] normalizes a valid trace id and rejects malformed ones', () => {
    expect(propsOf({ ...VALID, traceId: '4BF92F3577B34DA6A3CE929D0E0E4736' }).traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(errorsOf({ ...VALID, traceId: 'xyz' })).toEqual([expect.objectContaining({ field: 'traceId', code: 'INVALID_TRACE_ID' })]);
  });

  it('[FR-02] accepts primitive attributes', () => {
    expect(propsOf({ ...VALID, attributes: { status: 500, path: '/checkout', cached: false } }).attributes).toEqual({
      status: 500,
      path: '/checkout',
      cached: false,
    });
  });

  it('[FR-02] rejects non-primitive, non-finite and overly long attribute entries', () => {
    const errors = errorsOf({ ...VALID, attributes: { nested: { a: 1 }, nan: Number.NaN, list: [1], ['k'.repeat(65)]: 'x' } });
    expect(errors.map((e) => e.code).sort()).toEqual([
      'INVALID_ATTRIBUTE_KEY',
      'INVALID_ATTRIBUTE_VALUE',
      'INVALID_ATTRIBUTE_VALUE',
      'INVALID_ATTRIBUTE_VALUE',
    ]);
  });

  it('[FR-02] rejects attributes that are not an object or have too many keys', () => {
    expect(errorsOf({ ...VALID, attributes: ['a'] })).toEqual([expect.objectContaining({ code: 'INVALID_ATTRIBUTES' })]);
    const many = Object.fromEntries(Array.from({ length: MAX_ATTRIBUTES + 1 }, (_, i) => [`k${i}`, i]));
    expect(errorsOf({ ...VALID, attributes: many })).toEqual([expect.objectContaining({ code: 'TOO_MANY_ATTRIBUTES' })]);
  });

  it('[FR-03] collects every validation error of an entry at once', () => {
    expect(errorsOf({}).map((e) => e.field)).toEqual(['message', 'source.type', 'source.name']);
  });
});

describe('LogEntry.restore', () => {
  it('rebuilds an entry from persisted props without re-validating', () => {
    const props = propsOf(VALID);
    const restored = LogEntry.restore(props);
    expect(restored.toProps()).toEqual(props);
    expect(restored.id).toBe('id-1');
    expect(restored.receivedAt).toEqual(NOW);
    expect(restored.source).toEqual({ type: 'web', name: 'url1' });
  });
});

describe('LogEntry.create strict input rules (fix round 1)', () => {
  it.each<[string]>([
    ['2026-12-16 11:00'],
    ['2026-12-16T11:00:00'],
    ['2026-02-31T00:00:00Z'],
    ['Dec 5 2026'],
    ['12'],
  ])('[FR-02] rejects non-strict ISO-8601 or impossible timestamp %p', (timestamp) => {
    expect(errorsOf({ ...VALID, timestamp })).toEqual([expect.objectContaining({ field: 'timestamp', code: 'INVALID_TIMESTAMP' })]);
  });

  it('[FR-02] accepts an ISO-8601 timestamp with a numeric offset and converts it to the same instant', () => {
    expect(propsOf({ ...VALID, timestamp: '2026-12-16T13:00:00+02:00' }).timestamp).toEqual(new Date('2026-12-16T11:00:00.000Z'));
  });

  it('[FR-02] accepts a fractional-second timestamp with Z', () => {
    expect(propsOf({ ...VALID, timestamp: '2026-12-16T11:59:30.123Z' }).timestamp).toEqual(new Date('2026-12-16T11:59:30.123Z'));
  });

  it.each<[string]>([['__proto__'], ['constructor'], ['prototype']])('[FR-02] rejects reserved attribute key %p', (key) => {
    const attributes = JSON.parse(`{"${key}":"x"}`) as Record<string, unknown>;
    expect(errorsOf({ ...VALID, attributes })).toEqual([
      expect.objectContaining({ field: `attributes.${key}`, code: 'INVALID_ATTRIBUTE_KEY' }),
    ]);
  });
});

describe('LogEntry.create boundaries', () => {
  it('[FR-02] keeps a message of exactly 32768 bytes and truncates one of 32769', () => {
    const exact = propsOf({ ...VALID, message: 'm'.repeat(MAX_MESSAGE_BYTES) });
    expect([exact.truncated, exact.message.length]).toEqual([false, MAX_MESSAGE_BYTES]);
    const over = propsOf({ ...VALID, message: 'm'.repeat(MAX_MESSAGE_BYTES + 1) });
    expect([over.truncated, over.message.length]).toEqual([true, MAX_MESSAGE_BYTES]);
  });

  it.each([16, 64])('[FR-02] accepts a %i-character trace id', (length) => {
    expect(propsOf({ ...VALID, traceId: 'a'.repeat(length) }).traceId).toHaveLength(length);
  });

  it.each([15, 65])('[FR-02] rejects a %i-character trace id', (length) => {
    expect(errorsOf({ ...VALID, traceId: 'a'.repeat(length) })).toEqual([expect.objectContaining({ code: 'INVALID_TRACE_ID' })]);
  });

  it('[FR-02] accepts exactly 50 attributes and rejects 51', () => {
    const attrs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(propsOf({ ...VALID, attributes: attrs(MAX_ATTRIBUTES) }).attributes)).toHaveLength(50);
    expect(errorsOf({ ...VALID, attributes: attrs(MAX_ATTRIBUTES + 1) })).toEqual([expect.objectContaining({ code: 'TOO_MANY_ATTRIBUTES' })]);
  });

  it('[FR-02] accepts a 64-character attribute key and rejects a 65-character one', () => {
    const key64 = 'k'.repeat(MAX_ATTRIBUTE_KEY_LENGTH);
    expect(propsOf({ ...VALID, attributes: { [key64]: 1 } }).attributes).toEqual({ [key64]: 1 });
    expect(errorsOf({ ...VALID, attributes: { [`${key64}k`]: 1 } })).toEqual([expect.objectContaining({ code: 'INVALID_ATTRIBUTE_KEY' })]);
  });

  it('[FR-02] rejects an empty attribute key', () => {
    expect(errorsOf({ ...VALID, attributes: { '': 1 } })).toEqual([expect.objectContaining({ code: 'INVALID_ATTRIBUTE_KEY' })]);
  });
});
