import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const VALID = {
  API_KEYS: 'key-aaaaaaaaaaaaaaaa, key-bbbbbbbbbbbbbbbb',
  ELASTICSEARCH_URL: 'http://localhost:9200',
  LOGSTASH_HOST: 'localhost',
  S3_BUCKET: 'logs-archive',
};

describe('loadConfig', () => {
  it('[NFR-06] applies defaults and parses lists and booleans', () => {
    expect(loadConfig({ ...VALID, S3_FORCE_PATH_STYLE: 'true' })).toMatchObject({
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      API_KEYS: ['key-aaaaaaaaaaaaaaaa', 'key-bbbbbbbbbbbbbbbb'],
      LOGSTASH_PORT: 5000,
      HOT_RETENTION_DAYS: 30,
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: true,
      REINDEX_PURGE_TIMEOUT_MS: 600_000,
    });
  });

  it('[NFR-06] reads the reindex purge timeout and rejects a non-positive one', () => {
    expect(loadConfig({ ...VALID, REINDEX_PURGE_TIMEOUT_MS: '120000' }).REINDEX_PURGE_TIMEOUT_MS).toBe(120_000);
    expect(() => loadConfig({ ...VALID, REINDEX_PURGE_TIMEOUT_MS: '0' })).toThrow(/REINDEX_PURGE_TIMEOUT_MS/);
  });

  it.each([
    ['missing API_KEYS', { ...VALID, API_KEYS: undefined }],
    ['short API key', { ...VALID, API_KEYS: 'short' }],
    ['invalid ES url', { ...VALID, ELASTICSEARCH_URL: 'not a url' }],
    ['non-numeric port', { ...VALID, PORT: 'abc' }],
  ])('[NFR-06] fails fast on %s', (_label, env) => {
    expect(() => loadConfig(env)).toThrow(/Invalid configuration/);
  });
});
