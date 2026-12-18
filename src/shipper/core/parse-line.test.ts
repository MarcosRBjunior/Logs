import { describe, expect, it } from 'vitest';
import { MAX_MESSAGE_CHARS, parseLine } from './parse-line.js';
import type { SourceRef } from './types.js';

const api: SourceRef = { type: 'web', name: 'financeia-api' };
const db: SourceRef = { type: 'database', name: 'financeia-db' };
const DOCKER_TS = '2026-12-16T12:00:00.000Z';
const ctx = (source: SourceRef = api, stream: 'stdout' | 'stderr' = 'stdout') => ({ stream, dockerTimestamp: DOCKER_TS, source });

describe('parseLine', () => {
  it('[FR-11] maps pino JSON: numeric level, msg, time, trace id and flattened attributes', () => {
    const line = JSON.stringify({
      level: 50,
      time: 1765886400000,
      pid: 1,
      hostname: 'x',
      reqId: 'req-1',
      traceId: '4BF92F35-77B3-4DA6-A3CE-929D0E0E4736',
      req: { method: 'GET', url: '/transactions' },
      res: { statusCode: 500 },
      msg: 'request errored',
    });
    expect(parseLine(line, ctx())).toEqual({
      timestamp: '2025-12-16T12:00:00.000Z',
      level: 'error',
      source: api,
      message: 'request errored',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      attributes: { reqId: 'req-1', 'req.method': 'GET', 'req.url': '/transactions', 'res.statusCode': 500 },
    });
  });

  it.each([
    [10, 'trace'],
    [20, 'debug'],
    [30, 'info'],
    [40, 'warn'],
    [50, 'error'],
    [60, 'fatal'],
    ['WARNING', 'warning'],
    ['verbose', 'info'],
  ])('[FR-11] maps JSON level %p to %p', (level, expected) => {
    expect(parseLine(JSON.stringify({ level, msg: 'x' }), ctx())?.level).toBe(expected);
  });

  it('[FR-11] keeps a non-hex trace id as an attribute instead of failing the entry', () => {
    const entry = parseLine(JSON.stringify({ level: 30, msg: 'x', traceId: 'not-hex!' }), ctx());
    expect(entry?.traceId).toBeUndefined();
    expect(entry?.attributes).toEqual({ trace_id_raw: 'not-hex!' });
  });

  it('[FR-11] maps MongoDB structured logs', () => {
    const line = JSON.stringify({
      t: { $date: '2026-12-16T11:59:00.000+00:00' },
      s: 'W',
      c: 'NETWORK',
      id: 22943,
      ctx: 'listener',
      msg: 'Connection refused',
    });
    expect(parseLine(line, ctx(db))).toEqual({
      timestamp: '2026-12-16T11:59:00.000Z',
      level: 'warn',
      source: db,
      message: 'Connection refused',
      attributes: { component: 'NETWORK', ctx: 'listener', mongoId: 22943 },
    });
  });

  it.each([
    ['2026-12-16 12:00:00.123 UTC [1] LOG:  database system is ready', 'info'],
    ['2026-12-16 12:00:00.123 UTC [9] WARNING:  there is no transaction in progress', 'warn'],
    ['2026-12-16 12:00:00.123 UTC [9] ERROR:  relation "x" does not exist', 'error'],
    ['2026-12-16 12:00:00.123 UTC [9] FATAL:  password authentication failed', 'fatal'],
  ])('[FR-11] maps PostgreSQL line "%s" to %s, even on stderr', (line, level) => {
    expect(parseLine(line, ctx(db, 'stderr'))).toEqual({ timestamp: DOCKER_TS, level, source: db, message: line });
  });

  it.each([
    ['TypeError: Cannot read properties of undefined', 'stdout', 'error'],
    ['request failed with 404', 'stdout', 'error'],
    ['Warning: deprecated option', 'stdout', 'warn'],
    ['Server listening on 3000', 'stdout', 'info'],
    ['npm notice new version available', 'stderr', 'warn'],
    ['3 errors found', 'stdout', 'error'],
    ['failing over to replica', 'stdout', 'error'],
    ['2 failures', 'stdout', 'error'],
    ['request errored', 'stdout', 'error'],
    ['Job FAILED after 3 attempts', 'stdout', 'error'],
    ['java.lang.NullPointerException at Foo.bar', 'stdout', 'error'],
    ['unhandled exception in worker', 'stdout', 'error'],
    ['fail: disk full', 'stdout', 'error'],
    ['failsafe mode enabled', 'stdout', 'info'],
    ['errorless run completed', 'stdout', 'info'],
    ['retrying with exceptional care', 'stdout', 'info'],
    // Documented limits of the heuristic: `_` is a word character, so snake_case keys do not end a word.
    ['request done error_code=0 failure_count=0', 'stdout', 'info'],
    ['rendering ErrorBoundary fallback', 'stdout', 'info'],
  ] as const)('[FR-11] classifies plain text "%s" on %s as %s', (line, stream, level) => {
    expect(parseLine(line, ctx(api, stream))?.level).toBe(level);
  });

  it('[FR-11] uses the raw line when JSON has no message, and the Docker timestamp when JSON has no time', () => {
    const line = JSON.stringify({ level: 30, event: 'boot' });
    expect(parseLine(line, ctx())).toMatchObject({ message: line, timestamp: DOCKER_TS, attributes: { event: 'boot' } });
  });

  it('[FR-11] ignores blank lines and caps very long messages', () => {
    expect(parseLine('   ', ctx())).toBeNull();
    expect(parseLine('x'.repeat(MAX_MESSAGE_CHARS + 10), ctx())?.message).toHaveLength(MAX_MESSAGE_CHARS);
  });

  it('[FR-11] keeps at most 50 attributes and skips non-primitive or oversized keys', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    const entry = parseLine(JSON.stringify({ level: 30, msg: 'x', ...many, list: [1], ['k'.repeat(65)]: 1 }), ctx());
    expect(Object.keys(entry?.attributes ?? {})).toHaveLength(50);
    expect(entry?.attributes).not.toHaveProperty('list');
  });

  it('[FR-11] drops empty and reserved attribute keys the API would reject, keeping the rest of the entry', () => {
    const line = '{"level":30,"msg":"x","":1,"__proto__":"p","constructor":"c","prototype":"t","nested":{"":2},"ok":true}';
    const entry = parseLine(line, ctx());
    expect(entry?.attributes).toEqual({ 'nested.': 2, ok: true });
    expect(Object.keys(entry?.attributes ?? {})).not.toContain('__proto__');
  });

  it('[FR-11] applies the API key-length limit: 64 characters kept, 65 dropped', () => {
    const entry = parseLine(JSON.stringify({ level: 30, msg: 'x', ['a'.repeat(64)]: 1, ['b'.repeat(65)]: 2 }), ctx());
    expect(entry?.attributes).toEqual({ ['a'.repeat(64)]: 1 });
  });

  it('[FR-11] never splits a UTF-16 surrogate pair when capping the message', () => {
    const line = `${'x'.repeat(MAX_MESSAGE_CHARS - 1)}😀tail`; // the emoji straddles the cap
    const message = parseLine(line, ctx())?.message ?? '';
    expect(message).toBe('x'.repeat(MAX_MESSAGE_CHARS - 1));
    expect(Buffer.from(message, 'utf8').toString('utf8')).toBe(message);
    expect(parseLine(`${'x'.repeat(MAX_MESSAGE_CHARS - 2)}😀tail`, ctx())?.message).toBe(`${'x'.repeat(MAX_MESSAGE_CHARS - 2)}😀`);
  });
});
