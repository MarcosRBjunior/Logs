import { parseStrictIso8601 } from '../../domain/shared/iso-8601.js';
import { ApplicationError } from '../errors.js';

export const DAY_MS = 86_400_000;

export const invalidQuery = (message: string): ApplicationError => new ApplicationError('INVALID_QUERY', message);

export function resolveTimeRange(
  input: { readonly from?: string; readonly to?: string },
  now: Date,
  opts: { readonly defaultWindowMs: number; readonly maxWindowMs: number },
): { from: Date; to: Date } {
  const to = input.to ? parseInstant(input.to, 'to') : new Date(now);
  const from = input.from ? parseInstant(input.from, 'from') : new Date(to.getTime() - opts.defaultWindowMs);
  if (from.getTime() > to.getTime()) throw invalidQuery('"from" must not be after "to"');
  if (to.getTime() - from.getTime() > opts.maxWindowMs) {
    throw invalidQuery(`time window must not exceed ${Math.round(opts.maxWindowMs / DAY_MS)} days`);
  }
  return { from, to };
}

export function normalizeSourceNames(raw: readonly string[] = []): string[] {
  return [...new Set(raw.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0))];
}

function parseInstant(value: string, field: string): Date {
  const date = parseStrictIso8601(value);
  if (date === null) throw invalidQuery(`"${field}" must be an ISO-8601 date-time with a zone, e.g. 2026-12-16T10:00:00Z`);
  return date;
}
