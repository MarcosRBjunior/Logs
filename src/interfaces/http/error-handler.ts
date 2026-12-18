import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ApplicationError, type ApplicationErrorCode } from '../../application/errors.js';

const STATUS_BY_CODE: Readonly<Record<ApplicationErrorCode, number>> = {
  EMPTY_BATCH: 400,
  BATCH_TOO_LARGE: 413,
  ARCHIVE_UNAVAILABLE: 503,
  INVALID_QUERY: 400,
  INVALID_COMMAND: 400,
};

const errorBody = (code: string, message: string, details?: unknown) => ({
  error: details === undefined ? { code, message } : { code, message, details },
});

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error instanceof ApplicationError) return reply.code(STATUS_BY_CODE[error.code]).send(errorBody(error.code, error.message));
  if (error instanceof ZodError) return reply.code(400).send(errorBody('INVALID_REQUEST', 'request validation failed', error.issues));

  // Fastify's own client errors (invalid JSON, body too large → 413) carry statusCode/code.
  if (typeof error.statusCode === 'number' && error.statusCode < 500) {
    return reply.code(error.statusCode).send(errorBody(error.code ?? 'BAD_REQUEST', error.message));
  }
  request.log.error({ err: error }, 'unhandled error');
  return reply.code(500).send(errorBody('INTERNAL', 'internal server error'));
}
