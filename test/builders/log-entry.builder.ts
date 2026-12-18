import { LogEntry, type RawLogInput } from '../../src/domain/log/log-entry.js';

export const DEFAULT_NOW = new Date('2026-12-16T12:00:00.000Z');

export function aLogEntry(overrides: Partial<RawLogInput> & { id?: string; now?: Date } = {}): LogEntry {
  const { id = 'id-1', now = DEFAULT_NOW, ...raw } = overrides;
  const result = LogEntry.create({ message: 'hello', source: { type: 'web', name: 'url1' }, ...raw }, { id, now });
  if (!result.ok) throw new Error(`invalid fixture: ${JSON.stringify(result.error)}`);
  return result.value;
}
