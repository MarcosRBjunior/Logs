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
    ['missing API_KEYS', { ...VALID, API_KEYS: undefined }, 'API_KEYS'],
    ['short API key', { ...VALID, API_KEYS: 'short' }, 'API_KEYS.0'],
    ['blank API key list', { ...VALID, API_KEYS: ' , ' }, 'API_KEYS'],
    ['invalid ES url', { ...VALID, ELASTICSEARCH_URL: 'not a url' }, 'ELASTICSEARCH_URL'],
    ['non-HTTP ES url', { ...VALID, ELASTICSEARCH_URL: 'ftp://localhost:9200' }, 'ELASTICSEARCH_URL'],
    ['invalid S3 endpoint', { ...VALID, S3_ENDPOINT: 'minio:9000' }, 'S3_ENDPOINT'],
    ['non-numeric port', { ...VALID, PORT: 'abc' }, 'PORT'],
    ['missing LOGSTASH_HOST', { ...VALID, LOGSTASH_HOST: undefined }, 'LOGSTASH_HOST'],
    ['short S3_BUCKET', { ...VALID, S3_BUCKET: 'ab' }, 'S3_BUCKET'],
  ])('[NFR-06] fails fast on %s and names the field', (_label, env, field) => {
    expect(() => loadConfig(env)).toThrow(new RegExp(`^Invalid configuration: ${field}: `));
  });

  it('[NFR-06] requires API keys of at least 16 characters (15 fails, 16 passes)', () => {
    expect(() => loadConfig({ ...VALID, API_KEYS: 'k'.repeat(15) })).toThrow(/^Invalid configuration: API_KEYS\.0: /);
    expect(loadConfig({ ...VALID, API_KEYS: 'k'.repeat(16) }).API_KEYS).toEqual(['k'.repeat(16)]);
  });

  it('[NFR-06] treats an empty S3_ENDPOINT as unset', () => {
    expect(loadConfig({ ...VALID, S3_ENDPOINT: '' }).S3_ENDPOINT).toBeUndefined();
    expect(loadConfig({ ...VALID, S3_ENDPOINT: 'http://minio:9000' }).S3_ENDPOINT).toBe('http://minio:9000');
  });
});
