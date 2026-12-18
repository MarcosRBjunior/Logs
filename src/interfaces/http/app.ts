import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { apiKeyGuard } from './auth.js';
import type { HttpDeps } from './deps.js';
import { errorHandler } from './error-handler.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerQueryRoutes } from './routes/query.js';

export const BODY_LIMIT_BYTES = 5 * 1024 * 1024;

export function buildApp(deps: HttpDeps): FastifyInstance {
  const options = {
    bodyLimit: BODY_LIMIT_BYTES,
    genReqId: (request: { headers: Record<string, string | string[] | undefined> }) => {
      const incoming = request.headers['x-request-id'];
      return typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128 ? incoming : randomUUID();
    },
  };
  const app: FastifyInstance = deps.logger ? Fastify({ ...options, loggerInstance: deps.logger }) : Fastify(options);

  app.addHook('onRequest', apiKeyGuard(deps.apiKeys));
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.setErrorHandler(errorHandler);

  registerHealthRoutes(app, deps);
  registerIngestRoutes(app, deps);
  registerQueryRoutes(app, deps);
  return app;
}
