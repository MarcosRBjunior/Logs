import type { estypes } from '@elastic/elasticsearch';
import { ApplicationError } from '../../application/errors.js';

export interface FilterCriteria {
  readonly from: Date;
  readonly to: Date;
  readonly text?: string | null;
  readonly levels?: readonly string[];
  readonly sourceTypes?: readonly string[];
  readonly sourceNames?: readonly string[];
  readonly traceId?: string | null;
}

export function buildFilterQuery(c: FilterCriteria): estypes.QueryDslQueryContainer {
  const filter: estypes.QueryDslQueryContainer[] = [{ range: { '@timestamp': { gte: c.from.toISOString(), lte: c.to.toISOString() } } }];
  if (c.levels && c.levels.length > 0) filter.push({ terms: { level: [...c.levels] } });
  if (c.sourceTypes && c.sourceTypes.length > 0) filter.push({ terms: { 'source.type': [...c.sourceTypes] } });
  if (c.sourceNames && c.sourceNames.length > 0) filter.push({ terms: { 'source.name': [...c.sourceNames] } });
  if (c.traceId) filter.push({ term: { trace_id: c.traceId } });
  const must: estypes.QueryDslQueryContainer[] = c.text
    ? [{ simple_query_string: { query: c.text, fields: ['message'], default_operator: 'and' } }]
    : [];
  return { bool: { filter, must } };
}

export function encodeCursor(sort: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(sort), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): estypes.SortResults {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string' || typeof v === 'number')) {
      return value as estypes.SortResults;
    }
  } catch {
    // fall through to the domain-level error below
  }
  throw new ApplicationError('INVALID_QUERY', 'cursor is invalid');
}
