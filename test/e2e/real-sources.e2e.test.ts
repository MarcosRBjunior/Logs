import { describe, expect, it } from 'vitest';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const HEADERS = { 'x-api-key': process.env.E2E_API_KEY ?? 'dev-key-change-me-0001' };
const SOURCES = [
  'financeia-api',
  'financeia-db',
  'livraria-api',
  'livraria-db',
  'notas-estoque',
  'notas-faturamento',
  'notas-db',
  'mapp-api',
  'mapp-db',
  'biblioteca-api',
  'biblioteca-db',
];

async function totalFor(source: string): Promise<number> {
  const res = await fetch(`${BASE_URL}/v1/logs/stats?source=${source}`, { headers: HEADERS });
  const body = (await res.json()) as { total: number };
  return body.total;
}

describe.runIf(process.env.E2E_REAL_SOURCES === '1')('real sources (author projects) through the shipper', () => {
  it.each(SOURCES)('[FR-12] receives logs from %s', async (source) => {
    const deadline = Date.now() + 120_000;
    let total = 0;
    while (total === 0 && Date.now() < deadline) {
      total = await totalFor(source);
      if (total === 0) await new Promise((r) => setTimeout(r, 2_000));
    }
    expect(total).toBeGreaterThan(0);
  });
});
