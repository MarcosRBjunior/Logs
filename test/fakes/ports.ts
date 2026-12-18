import type { LogCounts, LogReadModel, SearchCriteria, SearchPage, StatsCriteria } from '../../src/application/ports/log-read-model.js';
import type { LogEntry } from '../../src/domain/log/log-entry.js';
import type { ArchiveLocation, ArchiveRecord, LogArchive } from '../../src/application/ports/log-archive.js';
import type { LogIndexMaintenance } from '../../src/application/ports/log-index-maintenance.js';
import type { LogPipeline } from '../../src/application/ports/log-pipeline.js';
import type { AppLogger, Clock, IdGenerator } from '../../src/application/ports/system.js';

export class InMemoryLogArchive implements LogArchive {
  readonly entries: LogEntry[] = [];
  /** Corrupt lines to report while reading, each before the day's entry at index `before` (or at the end). */
  readonly corrupt: { before: number; location: ArchiveLocation; reason: string }[] = [];
  failWith: Error | null = null;
  readFailWith: Error | null = null;
  /** With readFailWith, fail after yielding this many of the day's entries instead of at once. */
  readFailAfter = 0;

  constructor(private readonly calls: string[] = []) {}

  async append(entries: readonly LogEntry[]): Promise<void> {
    this.calls.push('archive');
    if (this.failWith) throw this.failWith;
    this.entries.push(...entries);
  }

  async *read(date: string): AsyncIterable<ArchiveRecord> {
    this.calls.push('archive.read');
    const day = this.entries.filter((entry) => entry.receivedAt.toISOString().slice(0, 10) === date);
    for (let i = 0; i <= day.length; i += 1) {
      if (this.readFailWith && i === this.readFailAfter) throw this.readFailWith;
      for (const c of this.corrupt) if (c.before === i) yield { kind: 'corrupt', location: c.location, reason: c.reason };
      const entry = day[i];
      if (entry) yield { kind: 'entry', entry };
    }
  }
}

export class InMemoryLogPipeline implements LogPipeline {
  readonly published: LogEntry[][] = [];
  failWith: Error | null = null;
  /** When set, publish fails once this many batches have gone through. */
  failAfterBatches: number | null = null;

  constructor(private readonly calls: string[] = []) {}

  async publish(entries: readonly LogEntry[]): Promise<void> {
    this.calls.push('pipeline');
    if (this.failWith) throw this.failWith;
    if (this.failAfterBatches !== null && this.published.length >= this.failAfterBatches) throw new Error('pipeline down');
    this.published.push([...entries]);
  }
}

export class InMemoryLogIndexMaintenance implements LogIndexMaintenance {
  readonly purgedDays: string[] = [];
  failWith: Error | null = null;
  purgedCount = 0;

  constructor(private readonly calls: string[] = []) {}

  async purgeReceivedOn(date: string): Promise<number> {
    this.calls.push('purge');
    if (this.failWith) throw this.failWith;
    this.purgedDays.push(date);
    return this.purgedCount;
  }
}

export class FixedClock implements Clock {
  constructor(public current: Date) {}
  now(): Date {
    return new Date(this.current);
  }
}

export class SequentialIds implements IdGenerator {
  private counter = 0;
  next(): string {
    this.counter += 1;
    return `id-${String(this.counter).padStart(4, '0')}`;
  }
}

export class SpyLogger implements AppLogger {
  readonly infos: { obj: object; msg: string }[] = [];
  readonly warnings: { obj: object; msg: string }[] = [];
  readonly errors: { obj: object; msg: string }[] = [];
  info(obj: object, msg: string): void {
    this.infos.push({ obj, msg });
  }
  warn(obj: object, msg: string): void {
    this.warnings.push({ obj, msg });
  }
  error(obj: object, msg: string): void {
    this.errors.push({ obj, msg });
  }
}

export function emptyCounts(): LogCounts {
  return { total: 0, byLevel: { trace: 0, debug: 0, info: 0, warn: 0, error: 0, fatal: 0 }, bySource: [], histogram: [] };
}

export class StubLogReadModel implements LogReadModel {
  lastSearch: SearchCriteria | null = null;
  lastCounts: StatsCriteria | null = null;
  page: SearchPage = { items: [], nextCursor: null };
  countsResult: LogCounts = emptyCounts();
  failWith: Error | null = null;

  async search(criteria: SearchCriteria): Promise<SearchPage> {
    this.lastSearch = criteria;
    if (this.failWith) throw this.failWith;
    return this.page;
  }

  async counts(criteria: StatsCriteria): Promise<LogCounts> {
    this.lastCounts = criteria;
    if (this.failWith) throw this.failWith;
    return this.countsResult;
  }
}
