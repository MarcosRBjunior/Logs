import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { SequentialIds } from '../../../test/fakes/ports.js';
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
