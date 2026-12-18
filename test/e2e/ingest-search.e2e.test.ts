import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const HEADERS = { 'content-type': 'application/json', 'x-api-key': process.env.E2E_API_KEY ?? 'dev-key-change-me-0001' };

async function eventually<T>(probe: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`condition not met within ${timeoutMs} ms`);
}

describe('log aggregator end-to-end', () => {
  it('[FR-01][FR-05][FR-06] ingests logs from web and database sources and finds them through search', async () => {
    const marker = `e2e${randomUUID().replaceAll('-', '')}`;
    const ingest = await fetch(`${BASE_URL}/v1/logs`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({
        entries: [
          { source: { type: 'web', name: 'url1' }, level: 'info', message: `${marker} GET / 200` },
          { source: { type: 'web', name: 'url2' }, level: 'warning', message: `${marker} slow response` },
          { source: { type: 'database', name: 'db1' }, level: 'error', message: `${marker} deadlock detected` },
        ],
      }),
    });
    expect(ingest.status).toBe(202);
    expect(await ingest.json()).toMatchObject({ accepted: 3, indexing: 'queued' });

    const items = await eventually(async () => {
      const res = await fetch(`${BASE_URL}/v1/logs?q=${encodeURIComponent(marker)}`, { headers: HEADERS });
      const body = (await res.json()) as { items: { level: string; source: { name: string } }[] };
      return body.items.length === 3 ? body.items : null;
    }, 60_000);

    expect(items.map((i) => i.source.name).sort()).toEqual(['db1', 'url1', 'url2']);
    expect(items.find((i) => i.source.name === 'url2')?.level).toBe('warn');
  });
});
