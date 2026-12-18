import type { LogEntry } from '../../domain/log/log-entry.js';
import { ApplicationError, orUnavailable } from '../errors.js';
import type { LogArchive } from '../ports/log-archive.js';
import type { LogPipeline } from '../ports/log-pipeline.js';

export const REINDEX_BATCH_SIZE = 500;

export interface ReindexFromArchiveCommand {
  readonly date: string;
}

export interface ReindexResult {
  readonly republished: number;
}

export class ReindexFromArchiveHandler {
  constructor(private readonly deps: { readonly archive: LogArchive; readonly pipeline: LogPipeline }) {}

  async execute(command: ReindexFromArchiveCommand): Promise<ReindexResult> {
    assertCalendarDate(command.date);
    let republished = 0;
    let batch: LogEntry[] = [];
    const flush = async () => {
      const entries = batch;
      batch = [];
      await orUnavailable('PIPELINE_UNAVAILABLE', 'indexing pipeline is unavailable, retry the reindex later', () =>
        this.deps.pipeline.publish(entries),
      );
      republished += entries.length;
    };
    // Publish failures are already ApplicationErrors; anything else escaping the loop comes from reading the archive.
    await orUnavailable('ARCHIVE_UNAVAILABLE', 'log archive is unavailable, retry later', async () => {
      for await (const entry of this.deps.archive.read(command.date)) {
        batch.push(entry);
        if (batch.length === REINDEX_BATCH_SIZE) await flush();
      }
      if (batch.length > 0) await flush();
    });
    return { republished };
  }
}

function assertCalendarDate(date: string): void {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApplicationError('INVALID_COMMAND', 'date must be a valid calendar day in YYYY-MM-DD');
  }
}
