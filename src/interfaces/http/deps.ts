import type { FastifyBaseLogger } from 'fastify';
import type { IngestLogsHandler } from '../../application/commands/ingest-logs.js';
import type { ReindexFromArchiveHandler } from '../../application/commands/reindex-from-archive.js';
import type { GetLogStatsHandler } from '../../application/queries/get-log-stats.js';
import type { SearchLogsHandler } from '../../application/queries/search-logs.js';

export interface HttpDeps {
  readonly ingest: IngestLogsHandler;
  readonly reindex: ReindexFromArchiveHandler;
  readonly search: SearchLogsHandler;
  readonly stats: GetLogStatsHandler;
  readonly readiness: () => Promise<boolean>;
  readonly apiKeys: readonly string[];
  readonly logger?: FastifyBaseLogger;
}
