import { S3Client } from '@aws-sdk/client-s3';
import { Client } from '@elastic/elasticsearch';
import { pino } from 'pino';
import { IngestLogsHandler } from './application/commands/ingest-logs.js';
import { ReindexFromArchiveHandler } from './application/commands/reindex-from-archive.js';
import { GetLogStatsHandler } from './application/queries/get-log-stats.js';
import { SearchLogsHandler } from './application/queries/search-logs.js';
import { loadConfig } from './config.js';
import { ElasticsearchLogIndexMaintenance } from './infrastructure/elasticsearch/elasticsearch-log-index-maintenance.js';
import { ElasticsearchLogReadModel } from './infrastructure/elasticsearch/elasticsearch-log-read-model.js';
import { ensureSchema } from './infrastructure/elasticsearch/schema.js';
import { LogstashTcpPipeline } from './infrastructure/logstash/logstash-tcp-pipeline.js';
import { S3LogArchive } from './infrastructure/s3/s3-log-archive.js';
import { SystemClock } from './infrastructure/system/system-clock.js';
import { UuidIdGenerator } from './infrastructure/system/uuid-id-generator.js';
import { buildApp } from './interfaces/http/app.js';

const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL });

const elasticsearch = new Client({ node: config.ELASTICSEARCH_URL });
const s3 = new S3Client({ region: config.S3_REGION, endpoint: config.S3_ENDPOINT, forcePathStyle: config.S3_FORCE_PATH_STYLE });
await ensureSchema(elasticsearch, { hotRetentionDays: config.HOT_RETENTION_DAYS });

const clock = new SystemClock();
const ids = new UuidIdGenerator();
const archive = new S3LogArchive(s3, config.S3_BUCKET, ids);
const pipeline = new LogstashTcpPipeline({ host: config.LOGSTASH_HOST, port: config.LOGSTASH_PORT });
const readModel = new ElasticsearchLogReadModel(elasticsearch);
const index = new ElasticsearchLogIndexMaintenance(elasticsearch, undefined, { purgeTimeoutMs: config.REINDEX_PURGE_TIMEOUT_MS });

const app = buildApp({
  ingest: new IngestLogsHandler({ archive, pipeline, clock, ids, logger }),
  reindex: new ReindexFromArchiveHandler({ archive, pipeline, index, clock, logger }),
  search: new SearchLogsHandler({ readModel, clock }),
  stats: new GetLogStatsHandler({ readModel, clock }),
  readiness: async () => elasticsearch.ping().catch(() => false),
  apiKeys: config.API_KEYS,
  logger,
});

await app.listen({ host: config.HOST, port: config.PORT });

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app
      .close()
      .then(() => elasticsearch.close())
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      });
  });
}
