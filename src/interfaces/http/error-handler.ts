import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ApplicationError, type ApplicationErrorCode } from '../../application/errors.js';
import { BODY_LIMIT_BYTES } from './limits.js';

const STATUS_BY_CODE: Readonly<Record<ApplicationErrorCode, number>> = {
  EMPTY_BATCH: 400,
  BATCH_TOO_LARGE: 413,
  ARCHIVE_UNAVAILABLE: 503,
  PIPELINE_UNAVAILABLE: 503,
  READ_MODEL_UNAVAILABLE: 503,
  INVALID_QUERY: 400,
  INVALID_COMMAND: 400,
};

/** Fastify's own client errors, mapped to stable codes so its internal codes and messages never reach clients. */
const FASTIFY_CLIENT_ERRORS: Readonly<Record<string, { readonly code: string; readonly message: string }>> = {
  FST_ERR_CTP_INVALID_JSON_BODY: { code: 'INVALID_JSON', message: 'request body is not valid JSON' },
  FST_ERR_CTP_EMPTY_JSON_BODY: { code: 'INVALID_JSON', message: 'request body is not valid JSON' },
  FST_ERR_CTP_BODY_TOO_LARGE: { code: 'PAYLOAD_TOO_LARGE', message: `request body exceeds ${BODY_LIMIT_BYTES / (1024 * 1024)} MiB` },
  FST_ERR_CTP_INVALID_MEDIA_TYPE: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'content-type must be application/json' },
};

/** e.g. 405 → METHOD_NOT_ALLOWED / "method not allowed". */
function genericClientError(status: number): { code: string; message: string } {
  const reason = STATUS_CODES[status] ?? 'Bad Request';
  return { code: reason.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), message: reason.toLowerCase() };
}

const errorBody = (code: string, message: string, details?: unknown) => ({
  error: details === undefined ? { code, message } : { code, message, details },
});

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error instanceof ApplicationError) {
    const status = STATUS_BY_CODE[error.code];
    // Backend outages are logged with their cause; the client only sees the stable code and message.
    if (status >= 500) request.log.warn({ err: error.cause ?? error, code: error.code }, 'backend unavailable');
    return reply.code(status).send(errorBody(error.code, error.message));
  }
  if (error instanceof ZodError) return reply.code(400).send(errorBody('INVALID_REQUEST', 'request validation failed', error.issues));

  // Fastify's own client errors (invalid JSON, body too large, unsupported media type) carry statusCode/code.
  if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
    const { code, message } = FASTIFY_CLIENT_ERRORS[error.code] ?? genericClientError(error.statusCode);
    // The client only gets the stable code; the original error stays available to operators.
    request.log.info({ err: error, code }, 'client error');
    return reply.code(error.statusCode).send(errorBody(code, message));
  }
  request.log.error({ err: error }, 'unhandled error');
  return reply.code(500).send(errorBody('INTERNAL', 'internal server error'));
}
