import type { FastifyInstance } from 'fastify';
import { type Logger, pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { assertMatchesSchema } from '../../../test/contract/openapi.js';
import {
  emptyCounts,
  FixedClock,
  InMemoryLogArchive,
  InMemoryLogIndexMaintenance,
  InMemoryLogPipeline,
  SequentialIds,
  SpyLogger,
  StubLogReadModel,
} from '../../../test/fakes/ports.js';
import { IngestLogsHandler } from '../../application/commands/ingest-logs.js';
import { ReindexFromArchiveHandler } from '../../application/commands/reindex-from-archive.js';
import { GetLogStatsHandler } from '../../application/queries/get-log-stats.js';
import { SearchLogsHandler } from '../../application/queries/search-logs.js';
import { BODY_LIMIT_BYTES, buildApp } from './app.js';

const KEY = 'test-key-0123456789';
const AUTH = { 'x-api-key': KEY };
const NOW = new Date('2026-12-16T12:00:00.000Z');
const apps: FastifyInstance[] = [];

function setup(options: { ready?: boolean; search?: SearchLogsHandler; logger?: Logger } = {}) {
  const archive = new InMemoryLogArchive();
  const pipeline = new InMemoryLogPipeline();
  const readModel = new StubLogReadModel();
  const index = new InMemoryLogIndexMaintenance();
  const clock = new FixedClock(NOW);
  const app = buildApp({
    ingest: new IngestLogsHandler({ archive, pipeline, clock, ids: new SequentialIds(), logger: new SpyLogger() }),
    reindex: new ReindexFromArchiveHandler({ archive, pipeline, index, clock, logger: new SpyLogger() }),
    search: options.search ?? new SearchLogsHandler({ readModel, clock }),
    stats: new GetLogStatsHandler({ readModel, clock }),
    readiness: async () => options.ready ?? true,
    apiKeys: [KEY],
    ...(options.logger ? { logger: options.logger } : {}),
  });
  apps.push(app);
  return { app, archive, pipeline, readModel, index };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const entry = { message: 'GET / 200', source: { type: 'web', name: 'url1' } };

describe('health', () => {
  it('[FR-09] live and ready answer without an API key', async () => {
    const { app } = setup();
    const live = await app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
    assertMatchesSchema('Health', live.json());
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
  });

  it('[FR-09] ready answers 503 when Elasticsearch is down', async () => {
    const res = await setup({ ready: false }).app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable' });
  });
});

describe('authentication and tracing', () => {
  it.each([{}, { 'x-api-key': 'wrong' }])('[NFR-01] rejects /v1 requests without a valid key (%j)', async (headers) => {
    const res = await setup().app.inject({ method: 'GET', url: '/v1/logs', headers });
    expect(res.statusCode).toBe(401);
    assertMatchesSchema('Error', res.json());
  });

  it.each([
    ['GET', '/%76%31/logs'],
    ['POST', '/%76%31/admin/reindex'],
  ] as const)('[NFR-01] rejects percent-encoded /v1 path %s %s without a key', async (method, url) => {
    const res = await setup().app.inject({ method, url, payload: method === 'POST' ? { date: '2026-12-16' } : undefined });
    expect(res.statusCode).toBe(401);
    assertMatchesSchema('Error', res.json());
  });

  it('[NFR-05] echoes the incoming x-request-id or generates one', async () => {
    const { app } = setup();
    const echoed = await app.inject({ method: 'GET', url: '/health/live', headers: { 'x-request-id': 'req-123' } });
    expect(echoed.headers['x-request-id']).toBe('req-123');
    const generated = await app.inject({ method: 'GET', url: '/health/live' });
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('unknown routes', () => {
  it.each([
    ['GET', '/nope'],
    ['DELETE', '/health/live'],
  ] as const)('[NFR-05] answers %s %s with 404 and the contract Error body', async (method, url) => {
    const res = await setup().app.inject({ method, url });
    expect(res.statusCode).toBe(404);
    assertMatchesSchema('Error', res.json());
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: expect.stringContaining(url) } });
    expect(res.headers['x-request-id']).toBeDefined();
  });
});

describe('POST /v1/logs', () => {
  it('[FR-01] returns 202 with a contract-compliant IngestResult', async () => {
    const { app, archive } = setup();
    const res = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { entries: [entry, { message: '' }] } });
    expect(res.statusCode).toBe(202);
    assertMatchesSchema('IngestResult', res.json());
    expect(res.json()).toMatchObject({ accepted: 1, indexing: 'queued', rejected: [{ index: 1 }] });
    expect(archive.entries).toHaveLength(1);
  });

  it('[FR-01] maps empty, oversized and malformed batches to errors', async () => {
    const { app } = setup();
    const empty = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { entries: [] } });
    expect([empty.statusCode, empty.json().error.code]).toEqual([400, 'EMPTY_BATCH']);
    const big = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { entries: Array(1001).fill(entry) } });
    expect([big.statusCode, big.json().error.code]).toEqual([413, 'BATCH_TOO_LARGE']);
    const malformed = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { logs: [] } });
    expect([malformed.statusCode, malformed.json().error.code]).toEqual([400, 'INVALID_REQUEST']);
    assertMatchesSchema('Error', malformed.json());
  });

  it('[FR-03] rejects non-object entries individually and accepts the rest of the batch', async () => {
    const { app, archive } = setup();
    const res = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { entries: [entry, null, 42] } });
    expect(res.statusCode).toBe(202);
    assertMatchesSchema('IngestResult', res.json());
    expect(res.json()).toMatchObject({ accepted: 1, indexing: 'queued' });
    expect(res.json().rejected.map((r: { index: number }) => r.index)).toEqual([1, 2]);
    expect(res.json().rejected[0].errors[0].code).toBe('INVALID_ENTRY');
    expect(archive.entries).toHaveLength(1);
  });

  it('[FR-04] answers 503 when the archive is unavailable', async () => {
    const { app, archive } = setup();
    archive.failWith = new Error('s3 down');
    const res = await app.inject({ method: 'POST', url: '/v1/logs', headers: AUTH, payload: { entries: [entry] } });
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'ARCHIVE_UNAVAILABLE']);
  });

  it('[NFR-07] rejects bodies above 5 MiB with 413', async () => {
    const payload = JSON.stringify({ entries: [{ ...entry, message: 'x'.repeat(BODY_LIMIT_BYTES) }] });
    const res = await setup().app.inject({
      method: 'POST',
      url: '/v1/logs',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload,
    });
    expect(res.statusCode).toBe(413);
    assertMatchesSchema('Error', res.json());
  });
});

describe('client errors raised by Fastify', () => {
  const post = (headers: Record<string, string>, payload: string) =>
    setup().app.inject({ method: 'POST', url: '/v1/logs', headers: { ...AUTH, ...headers }, payload });

  it.each([
    ['invalid JSON', { 'content-type': 'application/json' }, '{"entries": [', 400, 'INVALID_JSON'],
    ['an empty JSON body', { 'content-type': 'application/json' }, '', 400, 'INVALID_JSON'],
    ['a prototype-poisoning body', { 'content-type': 'application/json' }, '{"__proto__": {"x": 1}}', 400, 'INVALID_JSON'],
    ['an unsupported content type', { 'content-type': 'application/xml' }, '<entries/>', 415, 'UNSUPPORTED_MEDIA_TYPE'],
  ] as const)('[NFR-05] maps %s to a contract Error with a fixed message', async (_label, headers, payload, status, code) => {
    const res = await post(headers, payload);
    expect([res.statusCode, res.json().error.code]).toEqual([status, code]);
    assertMatchesSchema('Error', res.json());
    expect(res.body).not.toMatch(/FST_|content-type is set|prototype property/);
  });

  it('[NFR-07] maps a body above the limit to 413 PAYLOAD_TOO_LARGE without the Fastify code', async () => {
    const res = await post({ 'content-type': 'application/json' }, JSON.stringify({ entries: [{ ...entry, message: 'x'.repeat(BODY_LIMIT_BYTES) }] }));
    expect(res.json()).toEqual({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'request body exceeds 5 MiB' } });
  });

  it('[NFR-05] logs the original client error for operators while the client gets only the stable code', async () => {
    const lines: Record<string, unknown>[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(JSON.parse(line)) });
    const { app } = setup({ logger });
    const res = await app.inject({ method: 'POST', url: '/v1/logs', headers: { ...AUTH, 'content-type': 'application/json' }, payload: '{"entries": [' });
    expect(res.json().error.code).toBe('INVALID_JSON');
    expect(lines).toContainEqual(
      expect.objectContaining({ msg: 'client error', code: 'INVALID_JSON', err: expect.objectContaining({ code: 'FST_ERR_CTP_INVALID_JSON_BODY' }) }),
    );
  });

  it('[NFR-05] answers any other 4xx with a generic code derived from the status and never the raw message', async () => {
    const { app } = setup();
    app.get('/teapot', async () => {
      throw Object.assign(new Error('internal detail 10.0.0.7'), { statusCode: 405 });
    });
    const res = await app.inject({ method: 'GET', url: '/teapot' });
    expect(res.statusCode).toBe(405);
    expect(res.json()).toEqual({ error: { code: 'METHOD_NOT_ALLOWED', message: 'method not allowed' } });
  });
});

describe('POST /v1/admin/reindex', () => {
  it('[FR-08] rebuilds a closed day and returns a ReindexResult', async () => {
    const { app, archive, index } = setup();
    archive.entries.push(aLogEntry({ now: new Date('2026-12-15T10:00:00.000Z') }));
    const res = await app.inject({ method: 'POST', url: '/v1/admin/reindex', headers: AUTH, payload: { date: '2026-12-15' } });
    expect(res.statusCode).toBe(200);
    assertMatchesSchema('ReindexResult', res.json());
    expect(res.json()).toEqual({ republished: 1 });
    expect(index.purgedDays).toEqual(['2026-12-15']);
  });

  it('[FR-08] reports skipped corrupt archive lines in a contract-compliant ReindexResult', async () => {
    const { app, archive } = setup();
    archive.entries.push(aLogEntry({ now: new Date('2026-12-15T10:00:00.000Z') }));
    archive.corrupt.push({ before: 0, location: { object: 'logs/dt=2026-12-15/source=url1/a.ndjson.gz', line: 2 }, reason: 'not JSON' });
    const res = await app.inject({ method: 'POST', url: '/v1/admin/reindex', headers: AUTH, payload: { date: '2026-12-15' } });
    expect(res.statusCode).toBe(200);
    assertMatchesSchema('ReindexResult', res.json());
    expect(res.json()).toEqual({ republished: 1, skipped: 1 });
  });

  it('[FR-08] answers 400 INVALID_COMMAND for the current UTC day', async () => {
    const res = await setup().app.inject({ method: 'POST', url: '/v1/admin/reindex', headers: AUTH, payload: { date: '2026-12-16' } });
    expect([res.statusCode, res.json().error.code]).toEqual([400, 'INVALID_COMMAND']);
    assertMatchesSchema('Error', res.json());
  });
});

describe('GET /v1/logs', () => {
  it('[FR-06] parses CSV filters and returns a contract-compliant SearchPage', async () => {
    const { app, readModel } = setup();
    readModel.page = {
      items: [
        {
          id: 'a',
          timestamp: NOW.toISOString(),
          receivedAt: NOW.toISOString(),
          level: 'error',
          source: { type: 'web', name: 'url1' },
          message: 'boom',
          traceId: null,
          attributes: { status: 500 },
          truncated: false,
        },
      ],
      nextCursor: 'next',
    };
    const res = await app.inject({ method: 'GET', url: '/v1/logs?q=boom&level=error,warn&sourceType=web&source=url1,url2&size=10', headers: AUTH });
    expect(res.statusCode).toBe(200);
    assertMatchesSchema('SearchPage', res.json());
    expect(readModel.lastSearch).toMatchObject({ text: 'boom', levels: ['error', 'warn'], sourceTypes: ['web'], sourceNames: ['url1', 'url2'], size: 10 });
  });

  it.each(['size=abc', 'size=', 'size=1.5'])('[FR-06] answers 400 with a contract Error for non-integer %s', async (qs) => {
    const res = await setup().app.inject({ method: 'GET', url: `/v1/logs?${qs}`, headers: AUTH });
    expect(res.statusCode).toBe(400);
    assertMatchesSchema('Error', res.json());
  });

  it.each(['from=1', 'from=12/01/2026'])('[FR-06] answers 400 INVALID_QUERY for a non-ISO-8601 instant (%s)', async (qs) => {
    const res = await setup().app.inject({ method: 'GET', url: `/v1/logs?${qs}`, headers: AUTH });
    expect([res.statusCode, res.json().error.code]).toEqual([400, 'INVALID_QUERY']);
    assertMatchesSchema('Error', res.json());
  });

  it('[FR-06] answers 400 INVALID_QUERY for invalid filters', async () => {
    const res = await setup().app.inject({ method: 'GET', url: '/v1/logs?level=loud', headers: AUTH });
    expect([res.statusCode, res.json().error.code]).toEqual([400, 'INVALID_QUERY']);
  });
});

describe('backend failures', () => {
  it.each(['/v1/logs', '/v1/logs/stats'])('[FR-06] answers 503 READ_MODEL_UNAVAILABLE on %s when Elasticsearch fails', async (url) => {
    const { app, readModel } = setup();
    readModel.failWith = new Error('connect ECONNREFUSED 10.0.0.7:9200');
    const res = await app.inject({ method: 'GET', url, headers: AUTH });
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'READ_MODEL_UNAVAILABLE']);
    assertMatchesSchema('Error', res.json());
    expect(res.body).not.toContain('10.0.0.7');
  });

  it('[FR-08] answers 503 PIPELINE_UNAVAILABLE when reindex cannot publish', async () => {
    const { app, archive, pipeline } = setup();
    archive.entries.push(aLogEntry({ now: new Date('2026-12-15T10:00:00.000Z') }));
    pipeline.failWith = new Error('ECONNREFUSED');
    const res = await app.inject({ method: 'POST', url: '/v1/admin/reindex', headers: AUTH, payload: { date: '2026-12-15' } });
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'PIPELINE_UNAVAILABLE']);
    assertMatchesSchema('Error', res.json());
  });

  it('[FR-06] answers 500 INTERNAL with a contract Error and no internal detail on an unexpected error', async () => {
    const { app } = setup({
      search: { execute: async () => Promise.reject(new Error('secret stack detail')) } as unknown as SearchLogsHandler,
    });
    const res = await app.inject({ method: 'GET', url: '/v1/logs', headers: AUTH });
    expect(res.statusCode).toBe(500);
    assertMatchesSchema('Error', res.json());
    expect(res.json()).toEqual({ error: { code: 'INTERNAL', message: 'internal server error' } });
    expect(res.body).not.toContain('secret');
  });
});

describe('GET /v1/logs/stats', () => {
  it('[FR-07] returns a contract-compliant LogStats', async () => {
    const { app, readModel } = setup();
    readModel.countsResult = { ...emptyCounts(), total: 2, byLevel: { ...emptyCounts().byLevel, error: 1, info: 1 } };
    const res = await app.inject({ method: 'GET', url: '/v1/logs/stats?interval=5m&from=2026-12-16T11:00:00Z', headers: AUTH });
    expect(res.statusCode).toBe(200);
    assertMatchesSchema('LogStats', res.json());
    expect(res.json().errorRate).toBe(0.5);
    expect(readModel.lastCounts?.interval).toBe('5m');
  });
});
