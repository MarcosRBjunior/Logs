import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { LogArchive } from '../../application/ports/log-archive.js';
import type { IdGenerator } from '../../application/ports/system.js';
import type { LogEntry } from '../../domain/log/log-entry.js';
import { fromLogDocument, type LogDocument, toLogDocument } from '../serialization/log-document.js';

const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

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
    await Promise.all([...partitions].map(([partition, group]) => this.putPartition(partition, group)));
  }

  async *read(date: string): AsyncIterable<LogEntry> {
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
        const text = gunzipSync(await response.Body.transformToByteArray()).toString('utf8');
        for (const line of text.split('\n')) {
          if (line.length > 0) yield fromLogDocument(JSON.parse(line) as LogDocument);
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
