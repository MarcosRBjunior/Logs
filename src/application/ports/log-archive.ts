import type { LogEntry } from '../../domain/log/log-entry.js';

/** Where a stored line lives: the archive object and its 1-based line number (null when the whole object is unreadable). */
export interface ArchiveLocation {
  readonly object: string;
  readonly line: number | null;
}

/** One line read back from the archive: a valid entry, or a line that could not be parsed or validated. */
export type ArchiveRecord =
  | { readonly kind: 'entry'; readonly entry: LogEntry }
  | { readonly kind: 'corrupt'; readonly location: ArchiveLocation; readonly reason: string };

/** Write model / source of truth: immutable, append-only, partitioned by UTC day of receivedAt. */
export interface LogArchive {
  append(entries: readonly LogEntry[]): Promise<void>;
  /**
   * Reads a day partition. A corrupt line is reported as a record instead of failing the read, so one bad line
   * cannot block the rest of the day; the read only throws when storage itself fails.
   * @param date UTC day in YYYY-MM-DD
   */
  read(date: string): AsyncIterable<ArchiveRecord>;
}
