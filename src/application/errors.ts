export type ApplicationErrorCode =
  | 'EMPTY_BATCH'
  | 'BATCH_TOO_LARGE'
  | 'ARCHIVE_UNAVAILABLE'
  | 'PIPELINE_UNAVAILABLE'
  | 'READ_MODEL_UNAVAILABLE'
  | 'INVALID_QUERY'
  | 'INVALID_COMMAND';

export type UnavailableCode = Extract<ApplicationErrorCode, `${string}_UNAVAILABLE`>;

export class ApplicationError extends Error {
  constructor(
    readonly code: ApplicationErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ApplicationError';
  }
}

/**
 * Runs a port call and turns any failure into an ApplicationError of the given *_UNAVAILABLE code.
 * An ApplicationError thrown by the port (for example INVALID_QUERY for a bad cursor) passes through unchanged.
 */
export async function orUnavailable<T>(code: UnavailableCode, message: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    if (cause instanceof ApplicationError) throw cause;
    throw new ApplicationError(code, message, { cause });
  }
}
