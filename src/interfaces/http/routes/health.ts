import type { FastifyInstance } from 'fastify';
import type { HttpDeps } from '../deps.js';

export function registerHealthRoutes(app: FastifyInstance, deps: Pick<HttpDeps, 'readiness'>): void {
  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_request, reply) => {
    const ready = await deps.readiness().catch(() => false);
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
  });
}
