import { type LogLevel, parseLogLevel } from '../../domain/log/log-level.js';
import { isSourceType, type SourceType } from '../../domain/log/log-source.js';
import { orUnavailable } from '../errors.js';
import type { LogReadModel, SearchPage } from '../ports/log-read-model.js';
import type { Clock } from '../ports/system.js';
import { DAY_MS, invalidQuery, normalizeSourceNames, resolveTimeRange } from './query-params.js';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;
export const MAX_TEXT_LENGTH = 512;
export const MAX_SEARCH_WINDOW_MS = 31 * DAY_MS;

export interface SearchLogsQuery {
  readonly text?: string;
  readonly levels?: readonly string[];
  readonly sourceTypes?: readonly string[];
  readonly sourceNames?: readonly string[];
  readonly traceId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly size?: number;
  readonly cursor?: string;
}

export class SearchLogsHandler {
  constructor(private readonly deps: { readonly readModel: LogReadModel; readonly clock: Clock }) {}

  async execute(query: SearchLogsQuery): Promise<SearchPage> {
    const { from, to } = resolveTimeRange(query, this.deps.clock.now(), { defaultWindowMs: DAY_MS, maxWindowMs: MAX_SEARCH_WINDOW_MS });
    const size = query.size ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalidQuery(`size must be an integer between 1 and ${MAX_PAGE_SIZE}`);
    }
    const text = query.text?.trim() || null;
    if (text !== null && text.length > MAX_TEXT_LENGTH) throw invalidQuery(`q must have at most ${MAX_TEXT_LENGTH} characters`);

    const criteria = {
      text,
      levels: parseLevels(query.levels),
      sourceTypes: parseSourceTypes(query.sourceTypes),
      sourceNames: normalizeSourceNames(query.sourceNames),
      traceId: query.traceId?.trim().toLowerCase() || null,
      from,
      to,
      size,
      cursor: query.cursor || null,
    };
    return orUnavailable('READ_MODEL_UNAVAILABLE', 'log search is unavailable, retry later', () => this.deps.readModel.search(criteria));
  }
}

function parseLevels(raw: readonly string[] = []): LogLevel[] {
  const levels = raw.map((value) => {
    const result = parseLogLevel(value);
    if (!result.ok) throw invalidQuery(`unknown level "${value}"`);
    return result.value;
  });
  return [...new Set(levels)];
}

function parseSourceTypes(raw: readonly string[] = []): SourceType[] {
  const types = raw.map((value) => {
    const normalized = value.trim().toLowerCase();
    if (!isSourceType(normalized)) throw invalidQuery(`unknown source type "${value}"`);
    return normalized;
  });
  return [...new Set(types)];
}
