import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HttpDeps } from '../deps.js';

// Elements stay unknown here: a non-object entry is rejected on its own by the handler (FR-03), not with the batch.
const IngestBody = z.object({ entries: z.array(z.unknown()) });
const ReindexBody = z.object({ date: z.string() });

export function registerIngestRoutes(app: FastifyInstance, deps: Pick<HttpDeps, 'ingest' | 'reindex'>): void {
  app.post('/logs', async (request, reply) => {
    const { entries } = IngestBody.parse(request.body);
    return reply.code(202).send(await deps.ingest.execute({ entries }));
  });

  app.post('/admin/reindex', async (request) => deps.reindex.execute(ReindexBody.parse(request.body)));
}
