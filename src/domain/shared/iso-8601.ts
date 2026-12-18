const ISO_8601_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Strict ISO-8601 date-time with a mandatory zone (`Z` or `±hh:mm`). The calendar date must round-trip,
 * so 2026-02-31 is rejected instead of rolling over to March, and so is hour 24 (V8 rolls T24:00 over to the
 * next day). Returns null for anything else.
 */
export function parseStrictIso8601(raw: string): Date | null {
  const match = ISO_8601_PATTERN.exec(raw);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (Number(match[4]) > 23) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  return parsed;
}
