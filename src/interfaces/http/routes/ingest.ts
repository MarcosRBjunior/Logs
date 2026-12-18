import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HttpDeps } from '../deps.js';

const IngestBody = z.object({ entries: z.array(z.record(z.string(), z.unknown())) });
const ReindexBody = z.object({ date: z.string() });

export function registerIngestRoutes(app: FastifyInstance, deps: Pick<HttpDeps, 'ingest' | 'reindex'>): void {
  app.post('/v1/logs', async (request, reply) => {
    const { entries } = IngestBody.parse(request.body);
    return reply.code(202).send(await deps.ingest.execute({ entries }));
  });

  app.post('/v1/admin/reindex', async (request) => deps.reindex.execute(ReindexBody.parse(request.body)));
}
