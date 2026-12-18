import { describe, expect, it } from 'vitest';
import { parseStrictIso8601 } from './iso-8601.js';

describe('parseStrictIso8601', () => {
  it.each([
    ['2026-12-16T10:00:00Z', '2026-12-16T10:00:00.000Z'],
    ['2026-12-16T23:59:59.999Z', '2026-12-16T23:59:59.999Z'],
    ['2026-12-16T00:00Z', '2026-12-16T00:00:00.000Z'],
    ['2026-12-16T12:00:00+02:00', '2026-12-16T10:00:00.000Z'],
  ])('[FR-02] parses %s', (raw, iso) => {
    expect(parseStrictIso8601(raw)?.toISOString()).toBe(iso);
  });

  // V8 accepts hour 24 and rolls it over to midnight of the next day; a strict parser must not.
  it.each(['2026-12-16T24:00:00Z', '2026-12-16T24:00Z', '2026-12-16T24:00:00.000+02:00', '2026-12-16T23:60:00Z', '2026-12-16T23:59:60Z'])(
    '[FR-02] rejects the out-of-range time of day %s',
    (raw) => {
      expect(parseStrictIso8601(raw)).toBeNull();
    },
  );

  it.each(['2026-02-31T00:00:00Z', '2026-12-16T10:00:00', '2026-12-16 10:00:00Z'])('[FR-02] rejects %s', (raw) => {
    expect(parseStrictIso8601(raw)).toBeNull();
  });
});
