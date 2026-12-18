import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { ArchiveRecord, LogArchive } from '../../application/ports/log-archive.js';
import type { IdGenerator } from '../../application/ports/system.js';
import type { LogEntry } from '../../domain/log/log-entry.js';
import { fromLogDocument, toLogDocument } from '../serialization/log-document.js';

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

/** PutObject requests in flight per append. A batch spanning many sources must not open one socket per partition. */
export const MAX_CONCURRENT_PUTS = 4;

export interface S3LogArchiveOptions {
  /** Keys per ListObjectsV2 page; undefined keeps the service default (1000 on AWS). */
  readonly listPageSize?: number;
}

/** Append-only archive: logs/dt=YYYY-MM-DD/source=<name>/<iso>-<id>.ndjson.gz. Works with AWS S3, GCS (interop) and MinIO. */
export class S3LogArchive implements LogArchive {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
    private readonly ids: IdGenerator,
    private readonly prefix = 'logs',
    private readonly options: S3LogArchiveOptions = {},
  ) {}

  async append(entries: readonly LogEntry[]): Promise<void> {
    const partitions = new Map<string, LogEntry[]>();
    for (const entry of entries) {
      const partition = `dt=${dayOf(entry.receivedAt)}/source=${entry.source.name}`;
      const group = partitions.get(partition);
      if (group) group.push(entry);
      else partitions.set(partition, [entry]);
    }
    const pending = [...partitions];
    let failed = false;
    const worker = async () => {
      // Workers share one queue; after the first failure they stop taking new partitions and append rejects.
      for (let next = pending.shift(); next && !failed; next = pending.shift()) {
        try {
          await this.putPartition(...next);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_PUTS, pending.length) }, worker));
  }

  /** Storage failures (list, get) throw; an undecodable object or line is yielded as a corrupt record. */
  async *read(date: string): AsyncIterable<ArchiveRecord> {
    let continuationToken: string | undefined;
    do {
      const page = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: `${this.prefix}/dt=${date}/`,
          ContinuationToken: continuationToken,
          MaxKeys: this.options.listPageSize,
        }),
      );
      for (const object of page.Contents ?? []) {
        if (!object.Key) continue;
        const response = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: object.Key }));
        if (!response.Body) continue;
        const bytes = await response.Body.transformToByteArray();
        let text: string;
        try {
          text = gunzipSync(bytes).toString('utf8');
        } catch (error) {
          yield { kind: 'corrupt', location: { object: object.Key, line: null }, reason: `not a readable gzip object: ${reasonOf(error)}` };
          continue;
        }
        const lines = text.split('\n');
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] as string;
          if (line.length === 0) continue;
          try {
            yield { kind: 'entry', entry: fromLogDocument(JSON.parse(line)) };
          } catch (error) {
            yield { kind: 'corrupt', location: { object: object.Key, line: index + 1 }, reason: reasonOf(error) };
          }
        }
      }
      continuationToken = page.NextContinuationToken;
    } while (continuationToken);
  }

  private async putPartition(partition: string, group: readonly LogEntry[]): Promise<void> {
    const first = group[0];
    if (!first) return;
    const stamp = first.receivedAt.toISOString().replaceAll(':', '-');
    const key = `${this.prefix}/${partition}/${stamp}-${this.ids.next()}.ndjson.gz`;
    const body = gzipSync(`${group.map((entry) => JSON.stringify(toLogDocument(entry))).join('\n')}\n`);
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: 'application/gzip' }));
  }
}
