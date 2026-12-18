import type { Client } from '@elastic/elasticsearch';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PURGE_TIMEOUT_MS, ElasticsearchLogIndexMaintenance } from './elasticsearch-log-index-maintenance.js';

function fakeClient(deleted?: number) {
  const calls: { params: Record<string, unknown>; options: Record<string, unknown> | undefined }[] = [];
  const client = {
    deleteByQuery: async (params: Record<string, unknown>, options?: Record<string, unknown>) => {
      calls.push({ params, options });
      return deleted === undefined ? {} : { deleted };
    },
  } as unknown as Client;
  return { client, calls };
}

describe('ElasticsearchLogIndexMaintenance', () => {
  it('[FR-08] purges by received_at over [day, day + 1), skipping version conflicts, with a long request timeout', async () => {
    const { client, calls } = fakeClient(3);
    await expect(new ElasticsearchLogIndexMaintenance(client).purgeReceivedOn('2026-12-10')).resolves.toBe(3);
    expect(calls).toEqual([
      {
        params: expect.objectContaining({
          index: 'logs-aggregator-default',
          conflicts: 'proceed',
          refresh: true,
          query: { range: { received_at: { gte: '2026-12-10T00:00:00.000Z', lt: '2026-12-11T00:00:00.000Z' } } },
        }),
        options: { requestTimeout: DEFAULT_PURGE_TIMEOUT_MS },
      },
    ]);
    // A busy day takes far longer than the client's 30 s default; the purge must not give up mid-way.
    expect(DEFAULT_PURGE_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('[FR-08] uses the configured purge timeout and reports 0 when Elasticsearch omits the count', async () => {
    const { client, calls } = fakeClient();
    await expect(new ElasticsearchLogIndexMaintenance(client, 'other', { purgeTimeoutMs: 1_234 }).purgeReceivedOn('2026-12-10')).resolves.toBe(0);
    expect(calls[0]?.params.index).toBe('other');
    expect(calls[0]?.options).toEqual({ requestTimeout: 1_234 });
  });
});
