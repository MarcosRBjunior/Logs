import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** NFR-01: every /v1/* route requires a valid x-api-key, compared in constant time. */
export function apiKeyGuard(apiKeys: readonly string[]) {
  const keys = apiKeys.map((key) => Buffer.from(key, 'utf8'));
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    if (!request.url.startsWith('/v1/')) return undefined;
    const header = request.headers['x-api-key'];
    const provided = typeof header === 'string' ? Buffer.from(header, 'utf8') : null;
    const valid = provided !== null && keys.some((key) => key.length === provided.length && timingSafeEqual(key, provided));
    if (valid) return undefined;
    return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'missing or invalid API key' } });
  };
}
