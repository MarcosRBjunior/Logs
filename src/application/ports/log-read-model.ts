import type { AttributeValue } from '../../domain/log/log-entry.js';
import type { LogLevel } from '../../domain/log/log-level.js';
import type { SourceType } from '../../domain/log/log-source.js';

export interface LogView {
  readonly id: string;
  readonly timestamp: string;
  readonly receivedAt: string;
  readonly level: LogLevel;
  readonly source: { readonly type: SourceType; readonly name: string };
  readonly message: string;
  readonly traceId: string | null;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
  readonly truncated: boolean;
}

export interface SearchCriteria {
  readonly text: string | null;
  readonly levels: readonly LogLevel[];
  readonly sourceTypes: readonly SourceType[];
  readonly sourceNames: readonly string[];
  readonly traceId: string | null;
  readonly from: Date;
  readonly to: Date;
  readonly size: number;
  readonly cursor: string | null;
}

export interface SearchPage {
  readonly items: readonly LogView[];
  readonly nextCursor: string | null;
}

export const STATS_INTERVALS = ['1m', '5m', '1h', '1d'] as const;
export type StatsInterval = (typeof STATS_INTERVALS)[number];

export function isStatsInterval(value: string): value is StatsInterval {
  return (STATS_INTERVALS as readonly string[]).includes(value);
}

export interface StatsCriteria {
  readonly from: Date;
  readonly to: Date;
  readonly interval: StatsInterval;
  readonly sourceNames: readonly string[];
}

export interface HistogramBucket {
  readonly start: string;
  readonly count: number;
  readonly errors: number;
}

export interface LogCounts {
  readonly total: number;
  readonly byLevel: Readonly<Record<LogLevel, number>>;
  readonly bySource: readonly { readonly name: string; readonly count: number }[];
  readonly histogram: readonly HistogramBucket[];
}

/** Query side: reads only the Elasticsearch projection. */
export interface LogReadModel {
  search(criteria: SearchCriteria): Promise<SearchPage>;
  counts(criteria: StatsCriteria): Promise<LogCounts>;
}
