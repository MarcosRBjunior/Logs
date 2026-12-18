import { z } from 'zod';

const ShipperEnv = z
  .object({
    AGGREGATOR_URL: z.url({ protocol: /^https?$/ }),
    AGGREGATOR_API_KEY: z.string().min(16),
    DOCKER_SOCKET: z.string().default('/var/run/docker.sock'),
    POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
    BATCH_MAX_ENTRIES: z.coerce.number().int().min(1).max(1000).default(500),
    FLUSH_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
    MAX_PENDING: z.coerce.number().int().positive().default(50_000),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  })
  // The buffer counts the batch in flight. With room for only one batch, every entry read while a full batch is
  // being sent would be dropped, even with a healthy aggregator; two batches leave a full batch of headroom.
  .superRefine((env, ctx) => {
    if (env.MAX_PENDING < 2 * env.BATCH_MAX_ENTRIES) {
      ctx.addIssue({ code: 'custom', path: ['MAX_PENDING'], message: `must be at least 2 × BATCH_MAX_ENTRIES (${2 * env.BATCH_MAX_ENTRIES})` });
    }
  });

export type ShipperConfig = z.output<typeof ShipperEnv>;

/** Below the API's 5 MiB body limit (NFR-07), leaving room for the JSON envelope. */
export const MAX_BATCH_BYTES = 4 * 1024 * 1024 - 1;

export const RETRY_BACKOFF = { baseDelayMs: 1_000, maxDelayMs: 30_000 } as const;

/** Final flush budget on SIGTERM; compose's default stop grace period is 10 s. */
export const SHUTDOWN_DEADLINE_MS = 8_000;

/** Serialized UTF-8 size of an entry, as it will travel in the request body. */
export const entrySizeBytes = (entry: unknown): number => Buffer.byteLength(JSON.stringify(entry));

/** FR-11 batching limits derived from the validated configuration. */
export function batchLimits(config: ShipperConfig) {
  return {
    maxEntries: config.BATCH_MAX_ENTRIES,
    maxBytes: MAX_BATCH_BYTES,
    maxPending: config.MAX_PENDING,
    flushIntervalMs: config.FLUSH_INTERVAL_MS,
  };
}

export function loadShipperConfig(env: NodeJS.ProcessEnv = process.env): ShipperConfig {
  const parsed = ShipperEnv.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid shipper configuration: ${issues}`);
  }
  return parsed.data;
}
