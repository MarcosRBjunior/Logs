/**
 * Traffic generator for the real log sources (FR-12).
 * Every 2 s it sends one round of requests to the six APIs of sources/docker-compose.yml: reads that succeed and
 * requests that fail on purpose (unknown id, invalid body, unknown route), so the logs carry a mix of levels.
 * Runs until DURATION_MS (default 60000) and never stops on a failed request.
 *
 * Usage: DURATION_MS=10000 npx tsx sources/traffic.ts
 */

interface TrafficRequest {
  readonly api: string;
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly url: string;
  readonly body?: () => unknown;
}

const HOST = process.env.SOURCES_HOST ?? 'http://127.0.0.1';
const DURATION_MS = Number(process.env.DURATION_MS ?? 60_000);
const INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 5_000;

const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const FINANCEIA = `${HOST}:4101`;
const LIVRARIA = `${HOST}:4102`;
const ESTOQUE = `${HOST}:4103`;
const FATURAMENTO = `${HOST}:4104`;
const MAPP = `${HOST}:4105`;
const BIBLIOTECA = `${HOST}:4106`;

const REQUESTS: readonly TrafficRequest[] = [
  // FinanceIA: a known merchant is classified by rules; an unknown one falls back to the LLM, which fails
  // without an API key, so the transaction is saved unclassified and flagged for review (still a 201).
  { api: 'financeia', method: 'GET', url: `${FINANCEIA}/health` },
  { api: 'financeia', method: 'GET', url: `${FINANCEIA}/classifications` },
  { api: 'financeia', method: 'GET', url: `${FINANCEIA}/metrics` },
  {
    api: 'financeia',
    method: 'POST',
    url: `${FINANCEIA}/transactions`,
    body: () => ({ description: 'UBER TRIP', amount: 23.5, transactionDate: new Date().toISOString(), type: 'debit' }),
  },
  {
    api: 'financeia',
    method: 'POST',
    url: `${FINANCEIA}/transactions`,
    body: () => ({ description: `LOJA ${unique()}`, amount: 99.9, transactionDate: new Date().toISOString(), type: 'debit' }),
  },
  { api: 'financeia', method: 'POST', url: `${FINANCEIA}/transactions`, body: () => ({ amount: -1 }) },
  { api: 'financeia', method: 'PATCH', url: `${FINANCEIA}/classifications/999999`, body: () => ({ category: 'Lazer' }) },

  // Teste_E2E (livraria)
  { api: 'livraria', method: 'GET', url: `${LIVRARIA}/autores` },
  { api: 'livraria', method: 'GET', url: `${LIVRARIA}/livros` },
  { api: 'livraria', method: 'GET', url: `${LIVRARIA}/autores/999999` },
  { api: 'livraria', method: 'POST', url: `${LIVRARIA}/autores`, body: () => ({ nome: `Autor ${unique()}`, nacionalidade: 'brasileira' }) },
  { api: 'livraria', method: 'POST', url: `${LIVRARIA}/autores`, body: () => ({}) },
  { api: 'livraria', method: 'POST', url: `${LIVRARIA}/vendas`, body: () => ({ idLivro: 999999, valor: 10, modoPagamento: 'PIX' }) },

  // MicroservicoGo: estoque and faturamento
  { api: 'estoque', method: 'GET', url: `${ESTOQUE}/produtos` },
  { api: 'estoque', method: 'POST', url: `${ESTOQUE}/produtos`, body: () => ({ codigo: `P-${unique()}`, descricao: 'Caneta', saldo: 10 }) },
  { api: 'estoque', method: 'GET', url: `${ESTOQUE}/produtos/999999` },
  { api: 'estoque', method: 'POST', url: `${ESTOQUE}/produtos`, body: () => ({ saldo: -1 }) },
  { api: 'faturamento', method: 'GET', url: `${FATURAMENTO}/notas` },
  { api: 'faturamento', method: 'GET', url: `${FATURAMENTO}/notas/999999` },
  { api: 'faturamento', method: 'POST', url: `${FATURAMENTO}/notas`, body: () => ({ itens: [] }) },

  // Mapp: the dataset is not synced in this environment, so data routes answer with server errors.
  { api: 'mapp', method: 'GET', url: `${MAPP}/health` },
  { api: 'mapp', method: 'GET', url: `${MAPP}/api/docs/openapi.json` },
  { api: 'mapp', method: 'GET', url: `${MAPP}/api/v1/countries/ZZZ` },
  { api: 'mapp', method: 'GET', url: `${MAPP}/does-not-exist` },

  // BibliotecaCrud: no request validation, so a malformed id surfaces as a 500.
  { api: 'biblioteca', method: 'GET', url: `${BIBLIOTECA}/livros` },
  { api: 'biblioteca', method: 'GET', url: `${BIBLIOTECA}/autores` },
  { api: 'biblioteca', method: 'POST', url: `${BIBLIOTECA}/autores`, body: () => ({ nome: `Autor ${unique()}`, nacionalidade: 'brasileira' }) },
  { api: 'biblioteca', method: 'GET', url: `${BIBLIOTECA}/livros/not-an-id` },
  { api: 'biblioteca', method: 'GET', url: `${BIBLIOTECA}/does-not-exist` },
];

async function send(request: TrafficRequest): Promise<string> {
  const body = request.body?.();
  try {
    const res = await fetch(request.url, {
      method: request.method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await res.arrayBuffer();
    return String(res.status);
  } catch (err) {
    return `failed (${err instanceof Error ? err.message : String(err)})`;
  }
}

async function round(n: number): Promise<void> {
  const results = await Promise.all(REQUESTS.map(async (request) => ({ request, status: await send(request) })));
  for (const { request, status } of results) {
    console.log(`#${n} ${request.api.padEnd(11)} ${request.method.padEnd(5)} ${new URL(request.url).pathname} -> ${status}`);
  }
}

const deadline = Date.now() + DURATION_MS;
let n = 0;
while (Date.now() < deadline) {
  const started = Date.now();
  n += 1;
  await round(n);
  const wait = Math.min(INTERVAL_MS - (Date.now() - started), deadline - Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}
console.log(`traffic done: ${n} rounds of ${REQUESTS.length} requests`);
