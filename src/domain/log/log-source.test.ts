import { describe, expect, it } from 'vitest';
import { parseLogSource } from './log-source.js';

describe('parseLogSource', () => {
  it('[FR-02] normalizes type and name to lower case', () => {
    expect(parseLogSource({ type: ' Web ', name: 'URL1' })).toEqual({ ok: true, value: { type: 'web', name: 'url1' } });
  });

  it('[FR-02] accepts names with dots, dashes and underscores', () => {
    expect(parseLogSource({ type: 'database', name: 'pg-main_01.replica' }).ok).toBe(true);
  });

  it('[FR-02] reports both fields when source is missing', () => {
    const result = parseLogSource(undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.map((e) => e.code)).toEqual(['INVALID_SOURCE_TYPE', 'INVALID_SOURCE_NAME']);
  });

  it.each<[unknown]>([
    [{ type: 'queue', name: 'x' }],
    [{ type: 'web', name: '-starts-with-dash' }],
    [{ type: 'web', name: 'has space' }],
    [{ type: 'web', name: 'a'.repeat(65) }],
    [{ type: 'web', name: 42 }],
  ])('[FR-02] rejects %j', (raw) => {
    expect(parseLogSource(raw).ok).toBe(false);
  });
});
