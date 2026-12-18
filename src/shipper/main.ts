import { pino } from 'pino';
import { RETRY_BACKOFF, batchLimits, entrySizeBytes, loadShipperConfig } from './config.js';
import { Batcher } from './core/batcher.js';
import { withRetry } from './core/retry.js';
import { ShipperService } from './core/shipper-service.js';
import type { ShipperEntry } from './core/types.js';
import { DockerClient } from './docker/docker-client.js';
import { AggregatorSink } from './http/aggregator-sink.js';

const config = loadShipperConfig();
const logger = pino({ level: config.LOG_LEVEL, name: 'log-shipper' });
const sink = new AggregatorSink({ baseUrl: config.AGGREGATOR_URL, apiKey: config.AGGREGATOR_API_KEY });
let stopping = false;

const batcher = new Batcher<ShipperEntry>({
  ...batchLimits(config),
  sizeOf: entrySizeBytes,
  send: async (batch) => {
    const result = await withRetry(() => sink.send(batch), {
      ...RETRY_BACKOFF,
      shouldStop: () => stopping,
      onRetry: (err, delayMs) => logger.warn({ err, delayMs, size: batch.length }, 'aggregator unavailable, retrying'),
    });
    if (result.rejected.length > 0) {
      logger.warn({ rejected: result.rejected.length, sample: result.rejected[0] }, 'entries rejected by the aggregator');
    }
  },
  onError: (err, batch) => logger.error({ err, size: batch.length }, 'batch dropped'),
  onDrop: (count) => logger.error({ count }, 'pending buffer full, oldest entries dropped'),
});

const service = new ShipperService({
  docker: new DockerClient(config.DOCKER_SOCKET),
  emit: (entry) => batcher.add(entry),
  logger,
  pollIntervalMs: config.POLL_INTERVAL_MS,
});

await service.start();
logger.info({ aggregator: config.AGGREGATOR_URL }, 'log shipper started');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    stopping = true;
    logger.info({ signal }, 'shutting down, flushing pending entries');
    void service
      .stop()
      .then(() => batcher.close())
      .then(() => process.exit(0));
  });
}
