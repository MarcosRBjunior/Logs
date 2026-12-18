import { Client } from '@elastic/elasticsearch';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SearchCriteria } from '../../application/ports/log-read-model.js';
import type { LogEntry, RawLogInput } from '../../domain/log/log-entry.js';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { CorruptLogDocumentError, toLogDocument } from '../serialization/log-document.js';
import { ElasticsearchLogIndexMaintenance } from './elasticsearch-log-index-maintenance.js';
import { ElasticsearchLogReadModel } from './elasticsearch-log-read-model.js';
import { DATA_STREAM, ensureSchema, ILM_POLICY, INDEX_TEMPLATE } from './schema.js';

const BASE = new Date('2026-12-16T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE.getTime() + minutes * 60_000);
const seed = (id: string, minute: number, raw: Partial<RawLogInput>) =>
  aLogEntry({ id, now: at(130), timestamp: at(minute).toISOString(), ...raw });

let container: StartedTestContainer;
let client: Client;
let readModel: ElasticsearchLogReadModel;

async function index(entries: LogEntry[]) {
  return client.bulk({
    refresh: 'wait_for',
    operations: entries.flatMap((e) => [{ create: { _index: DATA_STREAM, _id: e.id } }, toLogDocument(e)]),
  });
}

const criteria = (overrides: Partial<SearchCriteria> = {}): SearchCriteria => ({
  text: null,
  levels: [],
  sourceTypes: [],
  sourceNames: [],
  traceId: null,
  from: at(-10),
  to: at(120),
  size: 50,
  cursor: null,
  ...overrides,
});
const ids = async (c: SearchCriteria) => (await readModel.search(c)).items.map((i) => i.id);

beforeAll(async () => {
  container = await new GenericContainer('docker.elastic.co/elasticsearch/elasticsearch:8.15.3')
    .withEnvironment({ 'discovery.type': 'single-node', 'xpack.security.enabled': 'false', ES_JAVA_OPTS: '-Xms512m -Xmx512m' })
    .withExposedPorts(9200)
    .withWaitStrategy(Wait.forHttp('/_cluster/health?wait_for_status=yellow', 9200).forStatusCode(200))
    .withStartupTimeout(180_000)
    .start();
  client = new Client({ node: `http://${container.getHost()}:${container.getMappedPort(9200)}` });
  readModel = new ElasticsearchLogReadModel(client);
  await ensureSchema(client, { hotRetentionDays: 30 });
  await index([
    seed('a1', 0, { level: 'info', message: 'GET /home 200', source: { type: 'web', name: 'url1' } }),
    seed('a2', 1, { level: 'error', message: 'GET /checkout 500', source: { type: 'web', name: 'url2' } }),
    seed('a3', 2, {
      level: 'error',
      message: 'deadlock detected',
      source: { type: 'database', name: 'db1' },
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    }),
    seed('a4', 61, { level: 'warn', message: 'slow query 2300ms', source: { type: 'database', name: 'db1' } }),
  ]);
});

afterAll(async () => {
  await client?.close();
  await container?.stop();
});

describe('Elasticsearch schema', () => {
  it('[NFR-02] installs the ILM policy and the data stream index template', async () => {
    const policy = await client.ilm.getLifecycle({ name: ILM_POLICY });
    expect(policy[ILM_POLICY]?.policy.phases.delete?.min_age).toBe('30d');
    const template = await client.indices.getIndexTemplate({ name: INDEX_TEMPLATE });
    expect(template.index_templates[0]?.index_template.index_patterns).toEqual(['logs-aggregator-*']);
  });

  it('[NFR-02] is idempotent', async () => {
    await expect(ensureSchema(client, { hotRetentionDays: 30 })).resolves.toBeUndefined();
  });
});

describe('ElasticsearchLogReadModel.search', () => {
  it('[FR-06] returns newest first and applies every filter', async () => {
    expect(await ids(criteria())).toEqual(['a4', 'a3', 'a2', 'a1']);
    expect(await ids(criteria({ levels: ['error'] }))).toEqual(['a3', 'a2']);
    expect(await ids(criteria({ sourceTypes: ['database'] }))).toEqual(['a4', 'a3']);
    expect(await ids(criteria({ sourceNames: ['url2'] }))).toEqual(['a2']);
    expect(await ids(criteria({ text: 'checkout' }))).toEqual(['a2']);
    expect(await ids(criteria({ traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }))).toEqual(['a3']);
    expect(await ids(criteria({ from: at(60) }))).toEqual(['a4']);
  });

  it('[FR-06] paginates with an opaque cursor', async () => {
    const first = await readModel.search(criteria({ size: 3 }));
    expect(first.items.map((i) => i.id)).toEqual(['a4', 'a3', 'a2']);
    expect(first.nextCursor).not.toBeNull();
    const second = await readModel.search(criteria({ size: 3, cursor: first.nextCursor }));
    expect(second.items.map((i) => i.id)).toEqual(['a1']);
    expect(second.nextCursor).toBeNull();
  });

  it('[FR-06] returns a null cursor on the last page when the total is a multiple of size', async () => {
    const first = await readModel.search(criteria({ size: 2 }));
    expect(first.items.map((i) => i.id)).toEqual(['a4', 'a3']);
    expect(first.nextCursor).not.toBeNull();
    const second = await readModel.search(criteria({ size: 2, cursor: first.nextCursor }));
    expect(second.items.map((i) => i.id)).toEqual(['a2', 'a1']);
    expect(second.nextCursor).toBeNull();
  });

  it('[FR-06] returns an empty page when the index does not exist yet', async () => {
    const empty = new ElasticsearchLogReadModel(client, 'logs-aggregator-missing');
    expect(await empty.search(criteria())).toEqual({ items: [], nextCursor: null });
  });
});

describe('ElasticsearchLogReadModel.counts', () => {
  it('[FR-07] counts by level, by source and per time bucket', async () => {
    const counts = await readModel.counts({ from: at(0), to: at(119), interval: '1h', sourceNames: [] });
    expect(counts.total).toBe(4);
    expect(counts.byLevel).toEqual({ trace: 0, debug: 0, info: 1, warn: 1, error: 2, fatal: 0 });
    expect(counts.bySource).toEqual(
      expect.arrayContaining([
        { name: 'db1', count: 2 },
        { name: 'url1', count: 1 },
        { name: 'url2', count: 1 },
      ]),
    );
    expect(counts.histogram).toEqual([
      { start: '2026-12-16T10:00:00.000Z', count: 3, errors: 2 },
      { start: '2026-12-16T11:00:00.000Z', count: 1, errors: 0 },
    ]);
  });

  it('[FR-07] restricts counts to the requested sources', async () => {
    const counts = await readModel.counts({ from: at(0), to: at(119), interval: '1h', sourceNames: ['db1'] });
    expect(counts.total).toBe(2);
  });
});

describe('attribute values', () => {
  it('[FR-02] keeps a document whose attribute value exceeds the flattened keyword limit', async () => {
    const big = 'x'.repeat(40_000);
    const result = await index([
      // Outside the shared fixture window so the other assertions keep their counts.
      aLogEntry({ id: 'big-attr', now: at(600), timestamp: at(500).toISOString(), message: 'oversized attribute payload', source: { type: 'web', name: 'url9' }, attributes: { body: big } }),
    ]);
    expect(result.errors).toBe(false);
    const page = await readModel.search(criteria({ text: 'oversized', from: at(400), to: at(600) }));
    expect(page.items.map((i) => i.id)).toEqual(['big-attr']);
    expect(page.items[0]?.attributes.body).toBe(big);
  });
});

describe('corrupt documents', () => {
  it('[FR-06] makes the search fail instead of returning a half-decoded document', async () => {
    const day = new Date('2026-12-20T00:00:00.000Z');
    const doc = { ...toLogDocument(aLogEntry({ id: 'corrupt', now: day, timestamp: day.toISOString() })), level: 'loud' };
    await client.create({ index: DATA_STREAM, id: 'corrupt', document: doc, refresh: 'wait_for' });
    await expect(readModel.search(criteria({ from: day, to: new Date(day.getTime() + 60_000) }))).rejects.toBeInstanceOf(CorruptLogDocumentError);
  });
});

describe('ElasticsearchLogIndexMaintenance.purgeReceivedOn', () => {
  const countIds = async (logIds: string[]) =>
    (await client.count({ index: DATA_STREAM, query: { terms: { log_id: logIds } } })).count;

  it('[FR-08] deletes only the documents received on that UTC day', async () => {
    // @timestamp sits on a different day than received_at, so only a filter on received_at gives this result.
    const received = (receivedAt: string, timestamp: string, id: string) => aLogEntry({ id, now: new Date(receivedAt), timestamp });
    await index([
      received('2026-12-09T23:59:59.999Z', '2026-12-09T23:00:00.000Z', 'p-before'),
      received('2026-12-10T00:00:00.000Z', '2026-12-09T22:00:00.000Z', 'p-start'),
      received('2026-12-10T23:59:59.999Z', '2026-12-09T08:00:00.000Z', 'p-end'),
      received('2026-12-11T00:00:00.000Z', '2026-12-10T12:00:00.000Z', 'p-after'),
    ]);
    const maintenance = new ElasticsearchLogIndexMaintenance(client);

    expect(await maintenance.purgeReceivedOn('2026-12-10')).toBe(2);

    expect(await countIds(['p-start', 'p-end'])).toBe(0);
    expect(await countIds(['p-before', 'p-after'])).toBe(2);
    expect(await countIds(['a1', 'a2', 'a3', 'a4'])).toBe(4);
  });

  it('[FR-08] reports 0 when the data stream does not exist yet', async () => {
    expect(await new ElasticsearchLogIndexMaintenance(client, 'logs-aggregator-missing').purgeReceivedOn('2026-12-10')).toBe(0);
  });
});

describe('idempotency', () => {
  it('[FR-08] rejects a duplicate document with the same log_id', async () => {
    const result = await index([seed('a1', 0, { level: 'info', message: 'GET /home 200', source: { type: 'web', name: 'url1' } })]);
    expect(result.items[0]?.create?.status).toBe(409);
    expect(await ids(criteria())).toHaveLength(4);
  });
});
