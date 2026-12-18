import { orUnavailable } from '../errors.js';
import { isStatsInterval, type LogCounts, type LogReadModel, type StatsInterval } from '../ports/log-read-model.js';
import type { Clock } from '../ports/system.js';
import { DAY_MS, invalidQuery, normalizeSourceNames, resolveTimeRange } from './query-params.js';

export const MAX_BUCKETS = 1440;
const INTERVAL_MS: Readonly<Record<StatsInterval, number>> = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000, '1d': DAY_MS };

export interface GetLogStatsQuery {
  readonly from?: string;
  readonly to?: string;
  readonly interval?: string;
  readonly sourceNames?: readonly string[];
}

export interface LogStats extends LogCounts {
  readonly errorRate: number;
}

export class GetLogStatsHandler {
  constructor(private readonly deps: { readonly readModel: LogReadModel; readonly clock: Clock }) {}

  async execute(query: GetLogStatsQuery): Promise<LogStats> {
    const { from, to } = resolveTimeRange(query, this.deps.clock.now(), { defaultWindowMs: DAY_MS, maxWindowMs: 31 * DAY_MS });
    const interval = query.interval ?? '1h';
    if (!isStatsInterval(interval)) throw invalidQuery(`interval must be one of ${Object.keys(INTERVAL_MS).join(', ')}`);
    if ((to.getTime() - from.getTime()) / INTERVAL_MS[interval] > MAX_BUCKETS) {
      throw invalidQuery(`the requested window produces more than ${MAX_BUCKETS} buckets; use a larger interval`);
    }

    const criteria = { from, to, interval, sourceNames: normalizeSourceNames(query.sourceNames) };
    const counts = await orUnavailable('READ_MODEL_UNAVAILABLE', 'log statistics are unavailable, retry later', () =>
      this.deps.readModel.counts(criteria),
    );
    const errors = counts.byLevel.error + counts.byLevel.fatal;
    return { ...counts, errorRate: counts.total === 0 ? 0 : errors / counts.total };
  }
}
