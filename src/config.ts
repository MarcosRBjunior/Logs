import { z } from 'zod';

const httpUrl = () => z.url({ protocol: /^https?$/ });
/** Compose and .env files often carry `VAR=` for "not set"; treat the empty string as absent. */
const emptyAsUnset = (value: unknown) => (value === '' ? undefined : value);

const EnvSchema = z.object({
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  API_KEYS: z
    .string()
    .transform((value) => value.split(',').map((key) => key.trim()).filter((key) => key.length > 0))
    .pipe(z.array(z.string().min(16)).min(1)),
  ELASTICSEARCH_URL: httpUrl(),
  HOT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  /** Deadline for the reindex purge task (delete_by_query, polled); a busy day can take minutes to delete. */
  REINDEX_PURGE_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  LOGSTASH_HOST: z.string().min(1),
  LOGSTASH_PORT: z.coerce.number().int().positive().default(5000),
  S3_BUCKET: z.string().min(3),
  S3_REGION: z.string().default('us-east-1'),
  S3_ENDPOINT: z.preprocess(emptyAsUnset, httpUrl().optional()),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
});

export type AppConfig = z.output<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
