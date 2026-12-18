import { pino } from 'pino';
import { RETRY_BACKOFF, SHUTDOWN_DEADLINE_MS, batchLimits, entrySizeBytes, loadShipperConfig } from './config.js';
import { Delivery } from './core/delivery.js';
import { ShipperService } from './core/shipper-service.js';
import { DockerClient } from './docker/docker-client.js';
import { AggregatorSink } from './http/aggregator-sink.js';

const config = loadShipperConfig();
const logger = pino({ level: config.LOG_LEVEL, name: 'log-shipper' });
const sink = new AggregatorSink({
  baseUrl: config.AGGREGATOR_URL,
  apiKey: config.AGGREGATOR_API_KEY,
  onWarn: (message) => logger.warn({}, message),
});

const delivery = new Delivery({
  sink,
  limits: batchLimits(config),
  sizeOf: entrySizeBytes,
  backoff: RETRY_BACKOFF,
  shutdownDeadlineMs: SHUTDOWN_DEADLINE_MS,
  logger,
});

const service = new ShipperService({
  docker: new DockerClient(config.DOCKER_SOCKET),
  emit: (entry) => delivery.add(entry),
  logger,
  pollIntervalMs: config.POLL_INTERVAL_MS,
});

await service.start();
logger.info({ aggregator: config.AGGREGATOR_URL }, 'log shipper started');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down, flushing pending entries');
    void service
      .stop()
      .then(() => delivery.shutdown())
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      });
  });
}
