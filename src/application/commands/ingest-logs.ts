import { LogEntry, type RawLogInput } from '../../domain/log/log-entry.js';
import type { ValidationError } from '../../domain/shared/validation-error.js';
import { ApplicationError } from '../errors.js';
import type { LogArchive } from '../ports/log-archive.js';
import type { LogPipeline } from '../ports/log-pipeline.js';
import type { AppLogger, Clock, IdGenerator } from '../ports/system.js';

export const MAX_BATCH_SIZE = 1000;

export interface IngestLogsCommand {
  /** Untrusted input: any element may be a non-object, which is rejected on its own (FR-03). */
  readonly entries: readonly unknown[];
}

export interface RejectedEntry {
  readonly index: number;
  readonly errors: readonly ValidationError[];
}

export interface IngestLogsResult {
  readonly accepted: number;
  readonly rejected: readonly RejectedEntry[];
  readonly indexing: 'queued' | 'deferred' | 'none';
}

export interface IngestLogsDeps {
  readonly archive: LogArchive;
  readonly pipeline: LogPipeline;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: AppLogger;
}

export class IngestLogsHandler {
  constructor(private readonly deps: IngestLogsDeps) {}

  async execute(command: IngestLogsCommand): Promise<IngestLogsResult> {
    if (command.entries.length === 0) throw new ApplicationError('EMPTY_BATCH', 'entries must contain at least one log');
    if (command.entries.length > MAX_BATCH_SIZE) {
      throw new ApplicationError('BATCH_TOO_LARGE', `entries accepts at most ${MAX_BATCH_SIZE} logs per request`);
    }

    const now = this.deps.clock.now();
    const accepted: LogEntry[] = [];
    const rejected: RejectedEntry[] = [];
    command.entries.forEach((raw, index) => {
      if (!isPlainObject(raw)) {
        rejected.push({ index, errors: [{ field: '', code: 'INVALID_ENTRY', message: 'each entry must be a JSON object' }] });
        return;
      }
      const result = LogEntry.create(raw, { id: this.deps.ids.next(), now });
      if (result.ok) accepted.push(result.value);
      else rejected.push({ index, errors: result.error });
    });

    if (accepted.length === 0) return { accepted: 0, rejected, indexing: 'none' };

    try {
      await this.deps.archive.append(accepted);
    } catch (cause) {
      throw new ApplicationError('ARCHIVE_UNAVAILABLE', 'log archive is unavailable, retry later', { cause });
    }

    try {
      await this.deps.pipeline.publish(accepted);
      return { accepted: accepted.length, rejected, indexing: 'queued' };
    } catch (cause) {
      this.deps.logger.warn({ err: cause, count: accepted.length }, 'pipeline publish failed; entries are archived and can be reindexed');
      return { accepted: accepted.length, rejected, indexing: 'deferred' };
    }
  }
}

function isPlainObject(value: unknown): value is RawLogInput {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
