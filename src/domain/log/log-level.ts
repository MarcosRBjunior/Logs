import { err, ok, type Result } from '../shared/result.js';
import type { ValidationError } from '../shared/validation-error.js';

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const ALIASES: ReadonlyMap<string, LogLevel> = new Map<string, LogLevel>([
  ['warning', 'warn'],
  ['err', 'error'],
  ['critical', 'fatal'],
  ['crit', 'fatal'],
  ['information', 'info'],
  ['notice', 'info'],
]);

export function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

export function parseLogLevel(raw: unknown): Result<LogLevel, ValidationError> {
  if (raw === undefined) return ok<LogLevel>('info');
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (isLogLevel(normalized)) return ok(normalized);
    const alias = ALIASES.get(normalized);
    if (alias) return ok(alias);
  }
  return err({ field: 'level', code: 'INVALID_LEVEL', message: `level must be one of ${LOG_LEVELS.join(', ')}` });
}
