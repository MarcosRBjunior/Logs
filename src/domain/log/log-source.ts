import { err, ok, type Result } from '../shared/result.js';
import type { ValidationError } from '../shared/validation-error.js';

export const SOURCE_TYPES = ['web', 'database', 'application'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export interface LogSource {
  readonly type: SourceType;
  readonly name: string;
}

export const SOURCE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function isSourceType(value: string): value is SourceType {
  return (SOURCE_TYPES as readonly string[]).includes(value);
}

export function parseLogSource(raw: unknown): Result<LogSource, ValidationError[]> {
  const fields = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const type = typeof fields.type === 'string' ? fields.type.trim().toLowerCase() : '';
  const name = typeof fields.name === 'string' ? fields.name.trim().toLowerCase() : '';
  const errors: ValidationError[] = [];

  if (!isSourceType(type)) {
    errors.push({ field: 'source.type', code: 'INVALID_SOURCE_TYPE', message: `source.type must be one of ${SOURCE_TYPES.join(', ')}` });
  }
  if (!SOURCE_NAME_PATTERN.test(name)) {
    errors.push({ field: 'source.name', code: 'INVALID_SOURCE_NAME', message: `source.name must match ${SOURCE_NAME_PATTERN.source}` });
  }
  if (errors.length > 0) return err(errors);
  return ok({ type: type as SourceType, name });
}
