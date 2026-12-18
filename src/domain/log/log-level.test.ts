import { describe, expect, it } from 'vitest';
import { parseLogLevel } from './log-level.js';

describe('parseLogLevel', () => {
  it('[FR-02] defaults to info when the level is absent', () => {
    expect(parseLogLevel(undefined)).toEqual({ ok: true, value: 'info' });
  });

  it.each([
    ['INFO', 'info'],
    [' Warn ', 'warn'],
    ['warning', 'warn'],
    ['err', 'error'],
    ['critical', 'fatal'],
    ['crit', 'fatal'],
    ['information', 'info'],
    ['notice', 'info'],
    ['trace', 'trace'],
  ])('[FR-02] normalizes "%s" to "%s"', (raw, expected) => {
    expect(parseLogLevel(raw)).toEqual({ ok: true, value: expected });
  });

  it.each<[unknown]>([['verbose'], [42], [null], ['constructor'], ['']])('[FR-02] rejects %p', (raw) => {
    const result = parseLogLevel(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ field: 'level', code: 'INVALID_LEVEL' });
  });
});
