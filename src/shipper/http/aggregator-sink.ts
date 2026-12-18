import { RetryableError } from '../core/retry.js';
import type { ShipperEntry } from '../core/types.js';

export interface IngestResponse {
  readonly accepted: number;
  readonly rejected: readonly { readonly index: number; readonly errors: readonly { field: string; code: string; message: string }[] }[];
  readonly indexing: string;
}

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
    if (response.status === 202) return (await response.json()) as IngestResponse;
    const body = await response.text();
    if (response.status === 429 || response.status >= 500) throw new RetryableError(`aggregator answered ${response.status}: ${body}`);
    throw new NonRetryableError(response.status, `aggregator rejected the batch (${response.status}): ${body}`);
  }
}
