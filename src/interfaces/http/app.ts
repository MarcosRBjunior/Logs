import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { apiKeyGuard } from './auth.js';
import type { HttpDeps } from './deps.js';
import { errorHandler } from './error-handler.js';
import { BODY_LIMIT_BYTES } from './limits.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerIngestRoutes } from './routes/ingest.js';
import { registerQueryRoutes } from './routes/query.js';

export { BODY_LIMIT_BYTES };

export function buildApp(deps: HttpDeps): FastifyInstance {
  const options = {
    bodyLimit: BODY_LIMIT_BYTES,
    genReqId: (request: { headers: Record<string, string | string[] | undefined> }) => {
      const incoming = request.headers['x-request-id'];
      return typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128 ? incoming : randomUUID();
    },
  };
  const app: FastifyInstance = deps.logger ? Fastify({ ...options, loggerInstance: deps.logger }) : Fastify(options);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.setErrorHandler(errorHandler);
  // Fastify routes an unknown method on a known path here too (404, no 405), so one handler covers both.
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: `route ${request.method} ${request.url} not found` } }),
  );

  registerHealthRoutes(app, deps);
  // Auth is scoped by plugin encapsulation, not by URL matching (raw URLs may be percent-encoded).
  app.register(
    async (v1) => {
      v1.addHook('onRequest', apiKeyGuard(deps.apiKeys));
      registerIngestRoutes(v1, deps);
      registerQueryRoutes(v1, deps);
    },
    { prefix: '/v1' },
  );
  return app;
}
