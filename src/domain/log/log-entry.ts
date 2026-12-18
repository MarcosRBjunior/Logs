import { err, ok, type Result } from '../shared/result.js';
import type { ValidationError } from '../shared/validation-error.js';
import { type LogLevel, parseLogLevel } from './log-level.js';
import { type LogSource, parseLogSource } from './log-source.js';

export type AttributeValue = string | number | boolean;
export type Attributes = Readonly<Record<string, AttributeValue>>;

export interface RawLogInput {
  readonly timestamp?: unknown;
  readonly level?: unknown;
  readonly source?: unknown;
  readonly message?: unknown;
  readonly traceId?: unknown;
  readonly attributes?: unknown;
}

export interface LogEntryProps {
  readonly id: string;
  readonly timestamp: Date;
  readonly receivedAt: Date;
  readonly level: LogLevel;
  readonly source: LogSource;
  readonly message: string;
  readonly traceId: string | null;
  readonly attributes: Attributes;
  readonly truncated: boolean;
}

export interface CreateContext {
  readonly id: string;
  readonly now: Date;
}

export const MAX_MESSAGE_BYTES = 32 * 1024;
export const MAX_ATTRIBUTES = 50;
export const MAX_ATTRIBUTE_KEY_LENGTH = 64;
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const TRACE_ID_PATTERN = /^[0-9a-f]{16,64}$/;
const ISO_8601_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const RESERVED_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export class LogEntry {
  private constructor(private readonly props: LogEntryProps) {}

  static create(raw: RawLogInput, ctx: CreateContext): Result<LogEntry, ValidationError[]> {
    const errors: ValidationError[] = [];
    const collect = <T>(result: Result<T, ValidationError | ValidationError[]>, fallback: T): T => {
      if (result.ok) return result.value;
      errors.push(...(Array.isArray(result.error) ? result.error : [result.error]));
      return fallback;
    };

    const message = collect(parseMessage(raw.message), { text: '', truncated: false });
    const timestamp = collect(parseTimestamp(raw.timestamp, ctx.now), ctx.now);
    const level = collect<LogLevel>(parseLogLevel(raw.level), 'info');
    const source = collect<LogSource>(parseLogSource(raw.source), { type: 'application', name: 'unknown' });
    const traceId = collect<string | null>(parseTraceId(raw.traceId), null);
    const attributes = collect<Attributes>(parseAttributes(raw.attributes), {});

    if (errors.length > 0) return err(errors);
    return ok(
      new LogEntry({
        id: ctx.id,
        timestamp,
        receivedAt: new Date(ctx.now),
        level,
        source,
        message: message.text,
        traceId,
        attributes,
        truncated: message.truncated,
      }),
    );
  }

  static restore(props: LogEntryProps): LogEntry {
    return new LogEntry({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get receivedAt(): Date {
    return new Date(this.props.receivedAt);
  }

  get source(): LogSource {
    return this.props.source;
  }

  toProps(): LogEntryProps {
    return { ...this.props };
  }
}

function parseMessage(raw: unknown): Result<{ text: string; truncated: boolean }, ValidationError> {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return err({ field: 'message', code: 'MESSAGE_REQUIRED', message: 'message must be a non-empty string' });
  }
  const bytes = new TextEncoder().encode(raw);
  if (bytes.byteLength <= MAX_MESSAGE_BYTES) return ok({ text: raw, truncated: false });
  // Decoding a cut in the middle of a multi-byte sequence yields U+FFFD at the end: drop it.
  const text = new TextDecoder().decode(bytes.subarray(0, MAX_MESSAGE_BYTES)).replace(/\uFFFD$/, '');
  return ok({ text, truncated: true });
}

function parseTimestamp(raw: unknown, now: Date): Result<Date, ValidationError> {
  if (raw === undefined) return ok(new Date(now));
  const parsed = typeof raw === 'string' ? parseStrictIso8601(raw) : null;
  if (parsed === null) {
    return err({ field: 'timestamp', code: 'INVALID_TIMESTAMP', message: 'timestamp must be an ISO-8601 string with a zone' });
  }
  if (parsed.getTime() - now.getTime() > MAX_CLOCK_SKEW_MS) {
    return err({ field: 'timestamp', code: 'TIMESTAMP_IN_FUTURE', message: 'timestamp is more than 5 minutes in the future' });
  }
  return ok(parsed);
}

// Strict ISO-8601 with a mandatory zone. The calendar date must round-trip (rejects 2026-02-31).
function parseStrictIso8601(raw: string): Date | null {
  const match = ISO_8601_PATTERN.exec(raw);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  return parsed;
}

function parseTraceId(raw: unknown): Result<string | null, ValidationError> {
  if (raw === undefined || raw === null) return ok(null);
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (TRACE_ID_PATTERN.test(normalized)) return ok(normalized);
  }
  return err({ field: 'traceId', code: 'INVALID_TRACE_ID', message: 'traceId must have 16-64 hex characters' });
}

function parseAttributes(raw: unknown): Result<Attributes, ValidationError[]> {
  if (raw === undefined || raw === null) return ok({});
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return err([{ field: 'attributes', code: 'INVALID_ATTRIBUTES', message: 'attributes must be an object' }]);
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_ATTRIBUTES) {
    return err([{ field: 'attributes', code: 'TOO_MANY_ATTRIBUTES', message: `attributes accepts at most ${MAX_ATTRIBUTES} keys` }]);
  }
  const errors: ValidationError[] = [];
  const attributes: Record<string, AttributeValue> = {};
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > MAX_ATTRIBUTE_KEY_LENGTH || RESERVED_ATTRIBUTE_KEYS.has(key)) {
      errors.push({ field: `attributes.${key}`, code: 'INVALID_ATTRIBUTE_KEY', message: `keys must have 1-${MAX_ATTRIBUTE_KEY_LENGTH} characters and not be a reserved name` });
    } else if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      attributes[key] = value;
    } else {
      errors.push({ field: `attributes.${key}`, code: 'INVALID_ATTRIBUTE_VALUE', message: 'values must be string, finite number or boolean' });
    }
  }
  return errors.length > 0 ? err(errors) : ok(attributes);
}
