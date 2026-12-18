const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const API_KEY = process.env.API_KEY ?? 'dev-key-change-me-0001';

const SOURCES = [
  { type: 'web', name: 'url1', messages: ['GET / 200', 'GET /products 200', 'POST /cart 201', 'GET /checkout 500'] },
  { type: 'web', name: 'url2', messages: ['GET /api/health 200', 'GET /api/orders 200', 'GET /api/orders 504'] },
  { type: 'database', name: 'db1', messages: ['query ok 12ms', 'slow query 2300ms', 'deadlock detected'] },
] as const;

function levelFor(message: string): string {
  if (/5\d\d|deadlock/.test(message)) return 'error';
  if (/slow|504/.test(message)) return 'warning';
  return 'info';
}

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;

setInterval(async () => {
  const entries = Array.from({ length: 10 }, () => {
    const source = pick(SOURCES);
    const message = pick(source.messages);
    return { source: { type: source.type, name: source.name }, level: levelFor(message), message };
  });
  const res = await fetch(`${BASE_URL}/v1/logs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
    body: JSON.stringify({ entries }),
  });
  console.log(res.status, await res.text());
}, 1_000);
