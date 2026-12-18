import type { LogView } from '../../application/ports/log-read-model.js';
import { type AttributeValue, LogEntry } from '../../domain/log/log-entry.js';
import { isLogLevel, type LogLevel } from '../../domain/log/log-level.js';
import { isSourceType, type SourceType } from '../../domain/log/log-source.js';
import { parseStrictIso8601 } from '../../domain/shared/iso-8601.js';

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

/** What may be read back: older or externally written documents can omit the fields that have a default. */
type StoredLogDocument = Omit<LogDocument, 'trace_id' | 'attributes' | 'truncated'> &
  Partial<Pick<LogDocument, 'trace_id' | 'attributes' | 'truncated'>>;

/** A stored document (archive line or Elasticsearch _source) that does not have the canonical shape. */
export class CorruptLogDocumentError extends Error {
  constructor(id: unknown, problem: string) {
    super(`log document ${typeof id === 'string' && id.length > 0 ? id : '<unknown id>'}: ${problem}`);
    this.name = 'CorruptLogDocumentError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Same rule as FR-02: a strict ISO-8601 date-time with a zone. */
const isInstant = (value: unknown): value is string => typeof value === 'string' && parseStrictIso8601(value) !== null;

/**
 * Validates a stored document before it is trusted. The required fields must be present and well-formed; trace_id,
 * attributes and truncated may be absent (read as null, {} and false) but must have the right type when present.
 * A corrupt document throws instead of turning into an Invalid Date or a half-empty entry: search answers
 * 503 READ_MODEL_UNAVAILABLE and reindex 503 ARCHIVE_UNAVAILABLE, with the cause logged.
 */
export function parseLogDocument(raw: unknown): LogDocument {
  if (!isRecord(raw)) throw new CorruptLogDocumentError(undefined, 'not a JSON object');
  const id = raw.log_id;
  const fail = (problem: string): never => {
    throw new CorruptLogDocumentError(id, problem);
  };
  if (typeof id !== 'string' || id.length === 0) fail('log_id must be a non-empty string');
  if (!isInstant(raw['@timestamp'])) fail('@timestamp must be an ISO-8601 date-time');
  if (!isInstant(raw.received_at)) fail('received_at must be an ISO-8601 date-time');
  if (typeof raw.level !== 'string' || !isLogLevel(raw.level)) fail('level is not a known log level');
  const source = raw.source;
  if (!isRecord(source) || typeof source.type !== 'string' || !isSourceType(source.type) || typeof source.name !== 'string') {
    fail('source must have a known type and a string name');
  }
  if (typeof raw.message !== 'string') fail('message must be a string');
  if (raw.trace_id !== undefined && raw.trace_id !== null && typeof raw.trace_id !== 'string') fail('trace_id must be a string or null');
  if (raw.attributes !== undefined && !isRecord(raw.attributes)) fail('attributes must be an object');
  if (raw.truncated !== undefined && typeof raw.truncated !== 'boolean') fail('truncated must be a boolean');
  const doc = raw as unknown as StoredLogDocument;
  return {
    '@timestamp': doc['@timestamp'],
    log_id: doc.log_id,
    received_at: doc.received_at,
    level: doc.level,
    source: { type: doc.source.type, name: doc.source.name },
    message: doc.message,
    trace_id: doc.trace_id ?? null,
    attributes: { ...(doc.attributes ?? {}) },
    truncated: doc.truncated ?? false,
  };
}

/** @throws CorruptLogDocumentError */
export function fromLogDocument(raw: unknown): LogEntry {
  const doc = parseLogDocument(raw);
  return LogEntry.restore({
    id: doc.log_id,
    timestamp: new Date(doc['@timestamp']),
    receivedAt: new Date(doc.received_at),
    level: doc.level,
    source: { type: doc.source.type, name: doc.source.name },
    message: doc.message,
    traceId: doc.trace_id,
    attributes: doc.attributes,
    truncated: doc.truncated,
  });
}

/** @throws CorruptLogDocumentError */
export function toLogView(raw: unknown): LogView {
  const doc = parseLogDocument(raw);
  return {
    id: doc.log_id,
    timestamp: doc['@timestamp'],
    receivedAt: doc.received_at,
    level: doc.level,
    source: { type: doc.source.type, name: doc.source.name },
    message: doc.message,
    traceId: doc.trace_id,
    attributes: doc.attributes,
    truncated: doc.truncated,
  };
}
