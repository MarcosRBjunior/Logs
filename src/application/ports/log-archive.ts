import type { LogEntry } from '../../domain/log/log-entry.js';

/** Write model / source of truth: immutable, append-only, partitioned by UTC day of receivedAt. */
export interface LogArchive {
  append(entries: readonly LogEntry[]): Promise<void>;
  /** @param date UTC day in YYYY-MM-DD */
  read(date: string): AsyncIterable<LogEntry>;
}
