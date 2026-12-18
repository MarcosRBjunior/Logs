import type { LogView } from '../../application/ports/log-read-model.js';
import { type AttributeValue, LogEntry } from '../../domain/log/log-entry.js';
import type { LogLevel } from '../../domain/log/log-level.js';
import type { SourceType } from '../../domain/log/log-source.js';

/** Single wire format shared by the S3 archive (NDJSON), Logstash (json_lines) and Elasticsearch (_source). */
export interface LogDocument {
  readonly '@timestamp': string;
  readonly log_id: string;
  readonly received_at: string;
  readonly level: LogLevel;
  readonly source: { readonly type: SourceType; readonly name: string };
  readonly message: string;
  readonly trace_id: string | null;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
  readonly truncated: boolean;
}

export function toLogDocument(entry: LogEntry): LogDocument {
  const p = entry.toProps();
  return {
    '@timestamp': p.timestamp.toISOString(),
    log_id: p.id,
    received_at: p.receivedAt.toISOString(),
    level: p.level,
    source: { type: p.source.type, name: p.source.name },
    message: p.message,
    trace_id: p.traceId,
    attributes: { ...p.attributes },
    truncated: p.truncated,
  };
}

export function fromLogDocument(doc: LogDocument): LogEntry {
  return LogEntry.restore({
    id: doc.log_id,
    timestamp: new Date(doc['@timestamp']),
    receivedAt: new Date(doc.received_at),
    level: doc.level,
    source: { type: doc.source.type, name: doc.source.name },
    message: doc.message,
    traceId: doc.trace_id ?? null,
    attributes: { ...(doc.attributes ?? {}) },
    truncated: doc.truncated ?? false,
  });
}

export function toLogView(doc: LogDocument): LogView {
  return {
    id: doc.log_id,
    timestamp: doc['@timestamp'],
    receivedAt: doc.received_at,
    level: doc.level,
    source: { type: doc.source.type, name: doc.source.name },
    message: doc.message,
    traceId: doc.trace_id ?? null,
    attributes: { ...(doc.attributes ?? {}) },
    truncated: doc.truncated ?? false,
  };
}
