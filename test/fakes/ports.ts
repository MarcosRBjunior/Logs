import type { LogEntry } from '../../src/domain/log/log-entry.js';
import type { LogArchive } from '../../src/application/ports/log-archive.js';
import type { LogPipeline } from '../../src/application/ports/log-pipeline.js';
import type { AppLogger, Clock, IdGenerator } from '../../src/application/ports/system.js';

export class InMemoryLogArchive implements LogArchive {
  readonly entries: LogEntry[] = [];
  failWith: Error | null = null;

  constructor(private readonly calls: string[] = []) {}

  async append(entries: readonly LogEntry[]): Promise<void> {
    this.calls.push('archive');
    if (this.failWith) throw this.failWith;
    this.entries.push(...entries);
  }

  async *read(date: string): AsyncIterable<LogEntry> {
    for (const entry of this.entries) {
      if (entry.receivedAt.toISOString().slice(0, 10) === date) yield entry;
    }
  }
}

export class InMemoryLogPipeline implements LogPipeline {
  readonly published: LogEntry[][] = [];
  failWith: Error | null = null;

  constructor(private readonly calls: string[] = []) {}

  async publish(entries: readonly LogEntry[]): Promise<void> {
    this.calls.push('pipeline');
    if (this.failWith) throw this.failWith;
    this.published.push([...entries]);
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
