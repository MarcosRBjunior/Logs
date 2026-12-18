import { CreateBucketCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { gunzipSync, gzipSync } from 'node:zlib';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { SequentialIds } from '../../../test/fakes/ports.js';
import { toLogDocument } from '../serialization/log-document.js';
import { S3LogArchive } from './s3-log-archive.js';

const BUCKET = 'logs-archive';
let container: StartedTestContainer;
let s3: S3Client;

beforeAll(async () => {
  container = await new GenericContainer('chainguard/minio@sha256:2ef0154c31a4a98c80a338a39776e8797c13068bcfd9313fa77b8de95584fae5')
    .withCommand(['server', '/data'])
    .withEnvironment({ MINIO_ROOT_USER: 'minioadmin', MINIO_ROOT_PASSWORD: 'minioadmin' })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/minio/health/live', 9000).forStatusCode(200))
    .start();
  s3 = new S3Client({
    region: 'us-east-1',
    endpoint: `http://${container.getHost()}:${container.getMappedPort(9000)}`,
    forcePathStyle: true,
    credentials: { accessKeyId: 'minioadmin', secretAccessKey: 'minioadmin' },
  });
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
});

afterAll(async () => {
  s3?.destroy();
  await container?.stop();
});

describe('S3LogArchive', () => {
  it('[FR-04] writes one gzip NDJSON object per day/source partition', async () => {
    const archive = new S3LogArchive(s3, BUCKET, new SequentialIds());
    const now = new Date('2026-12-14T08:30:00.000Z');
    const entries = [
      aLogEntry({ id: 'w1', now, source: { type: 'web', name: 'url1' } }),
      aLogEntry({ id: 'w2', now, source: { type: 'web', name: 'url1' } }),
      aLogEntry({ id: 'd1', now, source: { type: 'database', name: 'db1' } }),
    ];

    await archive.append(entries);

    const listed = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'logs/dt=2026-12-14/' }));
    const keys = (listed.Contents ?? []).map((o) => o.Key).sort();
    expect(keys).toEqual([
      expect.stringMatching(/^logs\/dt=2026-12-14\/source=db1\/2026-12-14T08-30-00\.000Z-id-\d{4}\.ndjson\.gz$/),
      expect.stringMatching(/^logs\/dt=2026-12-14\/source=url1\/2026-12-14T08-30-00\.000Z-id-\d{4}\.ndjson\.gz$/),
    ]);

    const object = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: keys[1] }));
    const lines = gunzipSync(await object.Body!.transformToByteArray()).toString('utf8').trimEnd().split('\n');
    expect(lines.map((l) => JSON.parse(l))).toEqual([toLogDocument(entries[0]!), toLogDocument(entries[1]!)]);
  });

  it('[FR-08] reads a whole day partition back as entries', async () => {
    const archive = new S3LogArchive(s3, BUCKET, new SequentialIds(), 'replay');
    const now = new Date('2026-12-15T23:59:59.000Z');
    const written = [aLogEntry({ id: 'r1', now }), aLogEntry({ id: 'r2', now, source: { type: 'application', name: 'api' } })];
    await archive.append(written);
    await archive.append([aLogEntry({ id: 'next-day', now: new Date('2026-12-16T00:00:01.000Z') })]);

    const read = [];
    for await (const record of archive.read('2026-12-15')) if (record.kind === 'entry') read.push(record.entry.toProps());

    expect(read.sort((a, b) => a.id.localeCompare(b.id))).toEqual(written.map((e) => e.toProps()));
  });

  it('[FR-08] follows continuation tokens across listing pages', async () => {
    let listCalls = 0;
    const counting = {
      send: (command: Parameters<S3Client['send']>[0]) => {
        if (command instanceof ListObjectsV2Command) listCalls += 1;
        return s3.send(command);
      },
    } as unknown as S3Client;
    const archive = new S3LogArchive(counting, BUCKET, new SequentialIds(), 'paged', { listPageSize: 1 });
    const now = new Date('2026-12-13T09:00:00.000Z');
    const written = ['p1', 'p2', 'p3'].map((id, i) => aLogEntry({ id, now, source: { type: 'web', name: `src${i}` } }));
    await archive.append(written); // one object per source partition: three objects

    const read = [];
    for await (const record of archive.read('2026-12-13')) if (record.kind === 'entry') read.push(record.entry.id);

    expect(read.sort()).toEqual(['p1', 'p2', 'p3']);
    // At least one page per object; some servers also return a final empty page after the last key.
    expect(listCalls).toBeGreaterThanOrEqual(3);
  });

  it('[FR-08] reports a corrupt line stored in the bucket and still reads the valid ones', async () => {
    const archive = new S3LogArchive(s3, BUCKET, new SequentialIds(), 'corrupt');
    const good = aLogEntry({ id: 'ok1', now: new Date('2026-12-12T08:00:00.000Z') });
    const key = 'corrupt/dt=2026-12-12/source=url1/manual.ndjson.gz';
    const body = gzipSync(`{"broken":\n${JSON.stringify(toLogDocument(good))}\n`);
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: body }));

    const read = [];
    for await (const record of archive.read('2026-12-12')) read.push(record.kind === 'entry' ? record.entry.id : record.location);

    expect(read).toEqual([{ object: key, line: 1 }, 'ok1']);
  });
});
