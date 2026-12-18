import type { Client } from '@elastic/elasticsearch';
import type { LogCounts, LogReadModel, SearchCriteria, SearchPage, StatsCriteria } from '../../application/ports/log-read-model.js';
import { isLogLevel, LOG_LEVELS, type LogLevel } from '../../domain/log/log-level.js';
import { type LogDocument, toLogView } from '../serialization/log-document.js';
import { buildFilterQuery, decodeCursor, encodeCursor } from './query-builder.js';
import { DATA_STREAM } from './schema.js';

interface Bucket {
  readonly key: string;
  readonly doc_count: number;
}

interface StatsAggregations {
  readonly by_level: { readonly buckets: readonly Bucket[] };
  readonly by_source: { readonly buckets: readonly Bucket[] };
  readonly histogram: { readonly buckets: readonly { key: number; doc_count: number; errors: { doc_count: number } }[] };
}

export class ElasticsearchLogReadModel implements LogReadModel {
  constructor(
    private readonly client: Client,
    private readonly index: string = DATA_STREAM,
  ) {}

  async search(c: SearchCriteria): Promise<SearchPage> {
    const response = await this.client.search<LogDocument>({
      index: this.index,
      ignore_unavailable: true,
      size: c.size + 1, // one extra hit tells us whether another page exists
      track_total_hits: false,
      query: buildFilterQuery(c),
      sort: [{ '@timestamp': { order: 'desc' } }, { log_id: { order: 'desc' } }],
      ...(c.cursor ? { search_after: decodeCursor(c.cursor) } : {}),
    });
    const allHits = response.hits.hits;
    const hits = allHits.slice(0, c.size);
    const items = hits.flatMap((hit) => (hit._source ? [toLogView(hit._source)] : []));
    const last = hits.at(-1);
    const nextCursor = allHits.length > c.size && last?.sort ? encodeCursor(last.sort) : null;
    return { items, nextCursor };
  }

  async counts(c: StatsCriteria): Promise<LogCounts> {
    const response = await this.client.search<LogDocument, StatsAggregations>({
      index: this.index,
      ignore_unavailable: true,
      size: 0,
      track_total_hits: true,
      query: buildFilterQuery({ from: c.from, to: c.to, sourceNames: c.sourceNames }),
      aggs: {
        by_level: { terms: { field: 'level', size: LOG_LEVELS.length } },
        by_source: { terms: { field: 'source.name', size: 50 } },
        histogram: {
          date_histogram: {
            field: '@timestamp',
            fixed_interval: c.interval,
            min_doc_count: 0,
            extended_bounds: { min: c.from.getTime(), max: c.to.getTime() },
          },
          aggs: { errors: { filter: { terms: { level: ['error', 'fatal'] } } } },
        },
      },
    });

    const total = response.hits.total;
    const aggs = response.aggregations;
    const byLevel = Object.fromEntries(LOG_LEVELS.map((level) => [level, 0])) as Record<LogLevel, number>;
    for (const bucket of aggs?.by_level.buckets ?? []) {
      if (isLogLevel(bucket.key)) byLevel[bucket.key] = bucket.doc_count;
    }
    return {
      total: typeof total === 'number' ? total : (total?.value ?? 0),
      byLevel,
      bySource: (aggs?.by_source.buckets ?? []).map((b) => ({ name: b.key, count: b.doc_count })),
      histogram: (aggs?.histogram.buckets ?? []).map((b) => ({
        start: new Date(b.key).toISOString(),
        count: b.doc_count,
        errors: b.errors.doc_count,
      })),
    };
  }
}
