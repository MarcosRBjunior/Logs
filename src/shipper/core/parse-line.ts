import type { AttributeValue, ShipperEntry, SourceRef, StreamName } from './types.js';

export const MAX_MESSAGE_CHARS = 32_768;
// Same attribute rules as the API (FR-02): an entry carrying a key the API rejects would be rejected whole.
const MAX_ATTRIBUTES = 50;
const MAX_KEY_LENGTH = 64;
const FORBIDDEN_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const PINO_LEVELS: readonly (readonly [number, string])[] = [
  [10, 'trace'],
  [20, 'debug'],
  [30, 'info'],
  [40, 'warn'],
  [50, 'error'],
];
const KNOWN_LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'warning', 'error', 'err', 'fatal', 'critical', 'crit', 'information', 'notice']);
const MONGO_SEVERITY: ReadonlyMap<string, string> = new Map([
  ['F', 'fatal'],
  ['E', 'error'],
  ['W', 'warn'],
  ['I', 'info'],
  ['D', 'debug'],
]);
const POSTGRES_LINE = /\b(LOG|INFO|NOTICE|WARNING|ERROR|FATAL|PANIC|DEBUG[1-5]?|STATEMENT|DETAIL|HINT|CONTEXT):\s/;
const POSTGRES_LEVELS: ReadonlyMap<string, string> = new Map([
  ['WARNING', 'warn'],
  ['ERROR', 'error'],
  ['FATAL', 'fatal'],
  ['PANIC', 'fatal'],
]);
const RESERVED_KEYS = new Set(['level', 'msg', 'message', 'time', 'timestamp', 'pid', 'hostname', 'v', 'traceId', 'trace_id']);
const HEX_TRACE = /^[0-9a-f]{16,64}$/;
// Plain-text heuristics: FR-11 keywords must end a word, so "TypeError", "NullPointerException", "3 errors",
// "failing" and "failures" match, while "errorless", "failsafe" and "exceptional" do not. No leading boundary,
// so CamelCase class names still count.
const TEXT_ERROR = /(?:error(?:s|ed)?|exceptions?|fail(?:s|ed|ing|ures?)?)\b/i;
const TEXT_WARN = /\bwarn(ing)?\b/i;

export interface LineContext {
  readonly stream: StreamName;
  readonly dockerTimestamp: string | null;
  readonly source: SourceRef;
}

interface Parsed {
  readonly level: string;
  readonly message: string;
  readonly timestamp?: string;
  readonly traceId?: string;
  readonly attributes?: Record<string, AttributeValue>;
}

export function parseLine(text: string, ctx: LineContext): ShipperEntry | null {
  const line = text.trim();
  if (line.length === 0) return null;
  const json = tryParseObject(line);
  const parsed = json ? (isMongoLog(json) ? fromMongo(json) : fromPino(json, line)) : fromText(line, ctx.stream);
  const timestamp = parsed.timestamp ?? ctx.dockerTimestamp ?? undefined;
  return {
    ...(timestamp ? { timestamp } : {}),
    level: parsed.level,
    source: ctx.source,
    message: capMessage(parsed.message),
    ...(parsed.traceId ? { traceId: parsed.traceId } : {}),
    ...(parsed.attributes ? { attributes: parsed.attributes } : {}),
  };
}

/** Caps at MAX_MESSAGE_CHARS UTF-16 units without leaving half of a surrogate pair at the end. */
function capMessage(message: string): string {
  if (message.length <= MAX_MESSAGE_CHARS) return message;
  const last = message.charCodeAt(MAX_MESSAGE_CHARS - 1);
  const isHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  return message.slice(0, isHighSurrogate ? MAX_MESSAGE_CHARS - 1 : MAX_MESSAGE_CHARS);
}

function tryParseObject(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{')) return null;
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isMongoLog(o: Record<string, unknown>): boolean {
  return typeof o.s === 'string' && typeof o.msg === 'string' && typeof o.t === 'object' && o.t !== null;
}

function fromMongo(o: Record<string, unknown>): Parsed {
  const date = (o.t as Record<string, unknown>).$date;
  return {
    level: MONGO_SEVERITY.get((o.s as string).charAt(0)) ?? 'info',
    message: o.msg as string,
    timestamp: toIso(date),
    attributes: collectAttributes({ component: o.c, ctx: o.ctx, mongoId: o.id }),
  };
}

function fromPino(o: Record<string, unknown>, raw: string): Parsed {
  const message = typeof o.msg === 'string' ? o.msg : typeof o.message === 'string' ? o.message : raw;
  const attributes = collectAttributes(o);
  const rawTrace = o.traceId ?? o.trace_id;
  let traceId: string | undefined;
  if (typeof rawTrace === 'string') {
    const normalized = rawTrace.replaceAll('-', '').toLowerCase();
    if (HEX_TRACE.test(normalized)) traceId = normalized;
    else if (Object.keys(attributes).length < MAX_ATTRIBUTES) attributes.trace_id_raw = rawTrace;
  }
  return { level: jsonLevel(o.level), message, timestamp: toIso(o.time ?? o.timestamp), traceId, attributes };
}

function fromText(line: string, stream: StreamName): Parsed {
  const postgres = POSTGRES_LINE.exec(line);
  if (postgres) {
    const severity = postgres[1] as string;
    return { level: POSTGRES_LEVELS.get(severity) ?? (severity.startsWith('DEBUG') ? 'debug' : 'info'), message: line };
  }
  if (TEXT_ERROR.test(line)) return { level: 'error', message: line };
  if (TEXT_WARN.test(line)) return { level: 'warn', message: line };
  return { level: stream === 'stderr' ? 'warn' : 'info', message: line };
}

function jsonLevel(level: unknown): string {
  if (typeof level === 'number') {
    for (const [max, name] of PINO_LEVELS) if (level <= max) return name;
    return 'fatal';
  }
  if (typeof level === 'string') {
    const normalized = level.trim().toLowerCase();
    if (KNOWN_LEVELS.has(normalized)) return normalized;
  }
  return 'info';
}

function toIso(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function collectAttributes(o: Record<string, unknown>): Record<string, AttributeValue> {
  const attributes: Record<string, AttributeValue> = {};
  const put = (key: string, value: unknown) => {
    if (Object.keys(attributes).length >= MAX_ATTRIBUTES) return;
    if (key.length === 0 || key.length > MAX_KEY_LENGTH || FORBIDDEN_ATTRIBUTE_KEYS.has(key)) return;
    if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      attributes[key] = value;
    }
  };
  for (const [key, value] of Object.entries(o)) {
    if (RESERVED_KEYS.has(key)) continue;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [inner, innerValue] of Object.entries(value)) put(`${key}.${inner}`, innerValue);
    } else {
      put(key, value);
    }
  }
  return attributes;
}
