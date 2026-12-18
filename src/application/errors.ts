export type ApplicationErrorCode = 'EMPTY_BATCH' | 'BATCH_TOO_LARGE' | 'ARCHIVE_UNAVAILABLE' | 'INVALID_QUERY' | 'INVALID_COMMAND';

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
