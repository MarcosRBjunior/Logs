import type { LogEntry } from '../../domain/log/log-entry.js';
import { ApplicationError } from '../errors.js';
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
    for await (const entry of this.deps.archive.read(command.date)) {
      batch.push(entry);
      if (batch.length === REINDEX_BATCH_SIZE) {
        await this.deps.pipeline.publish(batch);
        republished += batch.length;
        batch = [];
      }
    }
    if (batch.length > 0) {
      await this.deps.pipeline.publish(batch);
      republished += batch.length;
    }
    return { republished };
  }
}

function assertCalendarDate(date: string): void {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApplicationError('INVALID_COMMAND', 'date must be a valid calendar day in YYYY-MM-DD');
  }
}
