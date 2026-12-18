import { RetryableError } from '../core/retry.js';
import type { ShipperEntry } from '../core/types.js';

export interface IngestResponse {
  readonly accepted: number;
  readonly rejected: readonly { readonly index: number; readonly errors: readonly { field: string; code: string; message: string }[] }[];
  readonly indexing: string;
}

/** 408 and 429 are the client errors that mean "try again later"; every 5xx is retried too. */
const isRetryableStatus = (status: number): boolean => status === 408 || status === 429 || status >= 500;

export class NonRetryableError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

export interface AggregatorSinkOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onWarn?: (message: string) => void;
}

export class AggregatorSink {
  private readonly url: string;

  constructor(private readonly opts: AggregatorSinkOptions) {
    this.url = `${opts.baseUrl.replace(/\/+$/, '')}/v1/logs`;
  }

  async send(entries: readonly ShipperEntry[]): Promise<IngestResponse> {
    let response: Response;
    try {
      response = await (this.opts.fetchImpl ?? fetch)(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.opts.apiKey },
        body: JSON.stringify({ entries }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
      });
    } catch (cause) {
      throw new RetryableError('aggregator unreachable', { cause });
    }
    if (response.status === 202) return this.readAccepted(response, entries.length);
    let body: string;
    try {
      body = await response.text();
    } catch (cause) {
      if (isRetryableStatus(response.status)) throw new RetryableError(`aggregator answered ${response.status}`, { cause });
      body = '';
    }
    if (isRetryableStatus(response.status)) throw new RetryableError(`aggregator answered ${response.status}: ${body}`);
    throw new NonRetryableError(response.status, `aggregator rejected the batch (${response.status}): ${body}`);
  }

  /**
   * The batch is already accepted: an unreadable or unexpected body must not make the shipper send it again,
   * nor break the caller that reads rejected[]. Missing fields fall back to "all accepted, nothing rejected".
   */
  private async readAccepted(response: Response, count: number): Promise<IngestResponse> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      this.opts.onWarn?.('aggregator accepted the batch but its response body was unreadable');
      return { accepted: count, rejected: [], indexing: 'unknown' };
    }
    const fields = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    return {
      accepted: typeof fields.accepted === 'number' ? fields.accepted : count,
      rejected: Array.isArray(fields.rejected) ? (fields.rejected as IngestResponse['rejected']) : [],
      indexing: typeof fields.indexing === 'string' ? fields.indexing : 'unknown',
    };
  }
}
