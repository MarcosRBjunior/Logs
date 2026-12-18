import { describe, expect, it } from 'vitest';
import { RetryableError } from '../core/retry.js';
import type { ShipperEntry } from '../core/types.js';
import { AggregatorSink, NonRetryableError } from './aggregator-sink.js';

const entry: ShipperEntry = { level: 'info', source: { type: 'web', name: 'mapp-api' }, message: 'GET / 200' };

function sinkReturning(response: Response | Error) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
  return { calls, sink: new AggregatorSink({ baseUrl: 'http://app:3000/', apiKey: 'key-0123456789abcdef', fetchImpl }) };
}

describe('AggregatorSink', () => {
  it('[FR-11] posts the batch to /v1/logs with the API key and returns the ingest result', async () => {
    const { sink, calls } = sinkReturning(new Response(JSON.stringify({ accepted: 1, rejected: [], indexing: 'queued' }), { status: 202 }));
    await expect(sink.send([entry])).resolves.toEqual({ accepted: 1, rejected: [], indexing: 'queued' });
    expect(calls[0]?.url).toBe('http://app:3000/v1/logs');
    expect(calls[0]?.init.headers).toMatchObject({ 'x-api-key': 'key-0123456789abcdef', 'content-type': 'application/json' });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ entries: [entry] });
  });

  it.each([503, 500, 429, 408])('[FR-11] treats %i as retryable', async (status) => {
    await expect(sinkReturning(new Response('down', { status })).sink.send([entry])).rejects.toBeInstanceOf(RetryableError);
  });

  it('[FR-11] treats network failures as retryable', async () => {
    await expect(sinkReturning(new TypeError('fetch failed')).sink.send([entry])).rejects.toBeInstanceOf(RetryableError);
  });

  it.each([400, 401, 413])('[FR-11] treats %i as non-retryable', async (status) => {
    await expect(sinkReturning(new Response('{}', { status })).sink.send([entry])).rejects.toBeInstanceOf(NonRetryableError);
  });

  it('[FR-11] keeps a 5xx retryable when its body cannot be read', async () => {
    const broken = new Response(new ReadableStream({ pull: (c) => c.error(new Error('reset')) }), { status: 503 });
    await expect(sinkReturning(broken).sink.send([entry])).rejects.toBeInstanceOf(RetryableError);
  });

  it('[FR-11] treats a 202 with an unparsable body as accepted and warns instead of retrying', async () => {
    const warnings: string[] = [];
    const calls: unknown[] = [];
    const fetchImpl = (async () => (calls.push(1), new Response('not json', { status: 202 }))) as unknown as typeof fetch;
    const sink = new AggregatorSink({
      baseUrl: 'http://app:3000',
      apiKey: 'key-0123456789abcdef',
      fetchImpl,
      onWarn: (msg) => warnings.push(msg),
    });
    await expect(sink.send([entry, entry])).resolves.toEqual({ accepted: 2, rejected: [], indexing: 'unknown' });
    expect(calls).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });

  it('[FR-11] returns the rejected[] of a 202 so the caller can report them', async () => {
    const rejected = [{ index: 0, errors: [{ field: 'message', code: 'MESSAGE_REQUIRED', message: 'message is required' }] }];
    const body = JSON.stringify({ accepted: 0, rejected, indexing: 'none' });
    await expect(sinkReturning(new Response(body, { status: 202 })).sink.send([entry])).resolves.toEqual({ accepted: 0, rejected, indexing: 'none' });
  });

  it.each([
    ['without rejected[]', { accepted: 1, indexing: 'queued' }, { accepted: 1, rejected: [], indexing: 'queued' }],
    ['with a non-array rejected', { accepted: 1, rejected: 'none', indexing: 'queued' }, { accepted: 1, rejected: [], indexing: 'queued' }],
    ['that is not an object', [1, 2], { accepted: 1, rejected: [], indexing: 'unknown' }],
  ])('[FR-11] tolerates a 202 body %s', async (_label, body, expected) => {
    await expect(sinkReturning(new Response(JSON.stringify(body), { status: 202 })).sink.send([entry])).resolves.toEqual(expected);
  });

  it('[FR-11] keeps a 429 retryable when its body cannot be read', async () => {
    const broken = new Response(new ReadableStream({ pull: (c) => c.error(new Error('reset')) }), { status: 429 });
    const error = await sinkReturning(broken).sink.send([entry]).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('aggregator answered 429');
  });

  it('[FR-11] drops a 4xx whose body cannot be read as non-retryable, with an empty body in the message', async () => {
    const broken = new Response(new ReadableStream({ pull: (c) => c.error(new Error('reset')) }), { status: 400 });
    const error = await sinkReturning(broken).sink.send([entry]).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(NonRetryableError);
    expect((error as Error).message).toBe('aggregator rejected the batch (400): ');
  });
});
