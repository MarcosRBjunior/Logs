import type { LogEntry } from '../../domain/log/log-entry.js';
import { ApplicationError, orUnavailable } from '../errors.js';
import type { LogArchive } from '../ports/log-archive.js';
import type { LogIndexMaintenance } from '../ports/log-index-maintenance.js';
import type { LogPipeline } from '../ports/log-pipeline.js';
import type { AppLogger, Clock } from '../ports/system.js';

export const REINDEX_BATCH_SIZE = 500;

export interface ReindexFromArchiveCommand {
  readonly date: string;
}

export interface ReindexResult {
  readonly republished: number;
  /** Archive lines that could not be parsed or validated; present only when some were skipped. */
  readonly skipped?: number;
}

export interface ReindexFromArchiveDeps {
  readonly archive: LogArchive;
  readonly pipeline: LogPipeline;
  readonly index: LogIndexMaintenance;
  readonly clock: Clock;
  readonly logger: AppLogger;
}

/**
 * Rebuilds one closed UTC day of the read model: purge the day's documents, then republish the archive partition.
 * The purge is what keeps the rebuild free of duplicates: _id dedup only works inside one backing index,
 * and the data stream rolls over daily. The current day is refused because the archive is still growing.
 */
export class ReindexFromArchiveHandler {
  constructor(private readonly deps: ReindexFromArchiveDeps) {}

  async execute(command: ReindexFromArchiveCommand): Promise<ReindexResult> {
    assertCalendarDate(command.date);
    const today = this.deps.clock.now().toISOString().slice(0, 10);
    if (command.date >= today) {
      throw new ApplicationError('INVALID_COMMAND', `day ${command.date} is still open; only days before ${today} (UTC) can be reindexed`);
    }

    const purged = await orUnavailable('READ_MODEL_UNAVAILABLE', 'read model is unavailable, retry the reindex later', () =>
      this.deps.index.purgeReceivedOn(command.date),
    );
    let republished = 0;
    let skipped = 0;
    let batch: LogEntry[] = [];
    const flush = async () => {
      const entries = batch;
      batch = [];
      await orUnavailable('PIPELINE_UNAVAILABLE', 'indexing pipeline is unavailable, retry the reindex later', () =>
        this.deps.pipeline.publish(entries),
      );
      republished += entries.length;
    };
    // Publish failures are already ApplicationErrors; anything else escaping the loop is a storage read failure.
    // A corrupt line is skipped and counted instead: failing on it would purge the day and never restore it.
    await orUnavailable('ARCHIVE_UNAVAILABLE', 'log archive is unavailable, retry later', async () => {
      for await (const record of this.deps.archive.read(command.date)) {
        if (record.kind === 'corrupt') {
          skipped += 1;
          this.deps.logger.warn({ date: command.date, ...record.location, reason: record.reason }, 'corrupt archive line skipped');
          continue;
        }
        batch.push(record.entry);
        if (batch.length === REINDEX_BATCH_SIZE) await flush();
      }
      if (batch.length > 0) await flush();
    });
    this.deps.logger.info({ date: command.date, purged, republished, skipped }, 'reindex finished');
    return skipped > 0 ? { republished, skipped } : { republished };
  }
}

function assertCalendarDate(date: string): void {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : new Date(Number.NaN);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApplicationError('INVALID_COMMAND', 'date must be a valid calendar day in YYYY-MM-DD');
  }
}
