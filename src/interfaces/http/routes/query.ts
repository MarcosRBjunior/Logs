import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HttpDeps } from '../deps.js';

const csv = z
  .string()
  .optional()
  .transform((value) => (value === undefined ? undefined : value.split(',').map((s) => s.trim()).filter((s) => s.length > 0)));

const SearchParams = z.object({
  q: z.string().optional(),
  level: csv,
  sourceType: csv,
  source: csv,
  traceId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  size: z.coerce.number().optional(),
  cursor: z.string().optional(),
});

const StatsParams = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  interval: z.string().optional(),
  source: csv,
});

export function registerQueryRoutes(app: FastifyInstance, deps: Pick<HttpDeps, 'search' | 'stats'>): void {
  app.get('/v1/logs', async (request) => {
    const p = SearchParams.parse(request.query);
    return deps.search.execute({
      text: p.q,
      levels: p.level,
      sourceTypes: p.sourceType,
      sourceNames: p.source,
      traceId: p.traceId,
      from: p.from,
      to: p.to,
      size: p.size,
      cursor: p.cursor,
    });
  });

  app.get('/v1/logs/stats', async (request) => {
    const p = StatsParams.parse(request.query);
    return deps.stats.execute({ from: p.from, to: p.to, interval: p.interval, sourceNames: p.source });
  });
}
