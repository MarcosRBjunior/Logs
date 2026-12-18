import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { SequentialIds } from '../../../test/fakes/ports.js';
import { toLogDocument } from '../serialization/log-document.js';
import { MAX_CONCURRENT_PUTS, S3LogArchive } from './s3-log-archive.js';

/** Counts PutObject calls and the highest number in flight at once; each call resolves on the next macrotask. */
function fakeS3(failKey?: (key: string) => boolean) {
  const stats = { puts: 0, inFlight: 0, maxInFlight: 0 };
  const s3 = {
    send: async (command: unknown) => {
      if (!(command instanceof PutObjectCommand)) throw new Error('unexpected command');
      stats.puts += 1;
      stats.inFlight += 1;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      stats.inFlight -= 1;
      if (failKey?.(command.input.Key ?? '')) throw new Error('s3 down');
      return {};
    },
  } as unknown as S3Client;
  return { s3, stats };
}

const manySources = (count: number) =>
  Array.from({ length: count }, (_, i) => aLogEntry({ id: `e${i}`, source: { type: 'web', name: `src${i}` } }));

describe('S3LogArchive.append', () => {
  it('[FR-04] writes nothing for an empty batch', async () => {
    const { s3, stats } = fakeS3();
    await expect(new S3LogArchive(s3, 'bucket', new SequentialIds()).append([])).resolves.toBeUndefined();
    expect(stats.puts).toBe(0);
  });

  it('[FR-04] uploads every partition with at most MAX_CONCURRENT_PUTS requests in flight', async () => {
    const { s3, stats } = fakeS3();
    await new S3LogArchive(s3, 'bucket', new SequentialIds()).append(manySources(MAX_CONCURRENT_PUTS * 3 + 1));
    expect(stats.puts).toBe(MAX_CONCURRENT_PUTS * 3 + 1);
    expect(stats.maxInFlight).toBe(MAX_CONCURRENT_PUTS);
  });

  it('[FR-04] rejects when any partition upload fails', async () => {
    const { s3 } = fakeS3((key) => key.includes('source=src5/'));
    await expect(new S3LogArchive(s3, 'bucket', new SequentialIds()).append(manySources(10))).rejects.toThrow('s3 down');
  });
});

/** Serves a fixed set of objects to ListObjectsV2/GetObject; a value of Error makes GetObject fail. */
function storedObjects(objects: Record<string, Buffer | Error>) {
  const s3 = {
    send: async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) return { Contents: Object.keys(objects).map((Key) => ({ Key })) };
      if (command instanceof GetObjectCommand) {
        const body = objects[command.input.Key ?? ''];
        if (body instanceof Error) throw body;
        return { Body: { transformToByteArray: async () => new Uint8Array(body ?? Buffer.alloc(0)) } };
      }
      throw new Error('unexpected command');
    },
  } as unknown as S3Client;
  return new S3LogArchive(s3, 'bucket', new SequentialIds());
}

const line = (id: string) => JSON.stringify(toLogDocument(aLogEntry({ id, now: new Date('2026-12-15T10:00:00.000Z') })));

describe('S3LogArchive.read', () => {
  it('[FR-08] reports unparsable and invalid lines with their object and line number, and keeps reading', async () => {
    const corruptDoc = JSON.stringify({ ...JSON.parse(line('x')), level: 'loud' });
    const archive = storedObjects({
      'logs/dt=2026-12-15/source=url1/a.ndjson.gz': gzipSync(`${line('a1')}\n{not json\n${line('a2')}\n`),
      'logs/dt=2026-12-15/source=url1/b.ndjson.gz': gzipSync(`${corruptDoc}\n${line('b1')}\n`),
      'logs/dt=2026-12-15/source=url1/c.ndjson.gz': Buffer.from('not gzip at all'),
    });
    const records = [];
    for await (const record of archive.read('2026-12-15')) records.push(record.kind === 'entry' ? record.entry.id : record);
    expect(records).toEqual([
      'a1',
      { kind: 'corrupt', location: { object: 'logs/dt=2026-12-15/source=url1/a.ndjson.gz', line: 2 }, reason: expect.stringContaining('JSON') },
      'a2',
      { kind: 'corrupt', location: { object: 'logs/dt=2026-12-15/source=url1/b.ndjson.gz', line: 1 }, reason: 'log document x: level is not a known log level' },
      'b1',
      { kind: 'corrupt', location: { object: 'logs/dt=2026-12-15/source=url1/c.ndjson.gz', line: null }, reason: expect.stringContaining('gzip') },
    ]);
  });

  it('[FR-08] still fails the read when storage itself fails', async () => {
    const archive = storedObjects({ 'logs/dt=2026-12-15/source=url1/a.ndjson.gz': new Error('connection reset') });
    const drain = async () => {
      for await (const _ of archive.read('2026-12-15')) {
        // drain
      }
    };
    await expect(drain()).rejects.toThrow('connection reset');
  });
});
