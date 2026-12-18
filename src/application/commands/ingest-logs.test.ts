import { describe, expect, it } from 'vitest';
import { FixedClock, InMemoryLogArchive, InMemoryLogPipeline, SequentialIds, SpyLogger } from '../../../test/fakes/ports.js';
import { IngestLogsHandler, MAX_BATCH_SIZE } from './ingest-logs.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');
const valid = (message = 'ok') => ({ message, source: { type: 'web', name: 'url1' } });

function setup() {
  const calls: string[] = [];
  const archive = new InMemoryLogArchive(calls);
  const pipeline = new InMemoryLogPipeline(calls);
  const logger = new SpyLogger();
  const handler = new IngestLogsHandler({ archive, pipeline, clock: new FixedClock(NOW), ids: new SequentialIds(), logger });
  return { calls, archive, pipeline, logger, handler };
}

describe('IngestLogsHandler', () => {
  it('[FR-01] rejects an empty batch', async () => {
    await expect(setup().handler.execute({ entries: [] })).rejects.toMatchObject({ code: 'EMPTY_BATCH' });
  });

  it('[FR-01] rejects batches above 1000 entries without touching any store', async () => {
    const { handler, calls } = setup();
    const entries = Array.from({ length: MAX_BATCH_SIZE + 1 }, () => valid());
    await expect(handler.execute({ entries })).rejects.toMatchObject({ code: 'BATCH_TOO_LARGE' });
    expect(calls).toEqual([]);
  });

  it('[FR-01] accepts a full batch of 1000 entries', async () => {
    const entries = Array.from({ length: MAX_BATCH_SIZE }, () => valid());
    expect((await setup().handler.execute({ entries })).accepted).toBe(MAX_BATCH_SIZE);
  });

  it('[FR-02] gives every accepted entry a fresh id and the same receivedAt', async () => {
    const { handler, archive } = setup();
    await handler.execute({ entries: [valid('a'), valid('b')] });
    expect(archive.entries.map((e) => e.id)).toEqual(['id-0001', 'id-0002']);
    expect(archive.entries.map((e) => e.receivedAt)).toEqual([NOW, NOW]);
  });

  it('[FR-03] accepts valid entries and reports invalid ones by their original index', async () => {
    const { handler, archive } = setup();
    const result = await handler.execute({ entries: [valid('a'), { message: '', source: { type: 'web', name: 'url1' } }, valid('c')] });
    expect(result.accepted).toBe(2);
    expect(result.rejected).toEqual([{ index: 1, errors: [expect.objectContaining({ field: 'message', code: 'MESSAGE_REQUIRED' })] }]);
    expect(archive.entries.map((e) => e.toProps().message)).toEqual(['a', 'c']);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a number', 42],
    ['a string', 'GET / 200'],
    ['an array', [valid()]],
  ])('[FR-03] rejects an entry that is %s on its own without failing the batch', async (_label, bad) => {
    const { handler, archive } = setup();
    const result = await handler.execute({ entries: [valid('a'), bad] });
    expect(result.accepted).toBe(1);
    expect(result.rejected).toEqual([{ index: 1, errors: [expect.objectContaining({ field: '', code: 'INVALID_ENTRY' })] }]);
    expect(archive.entries).toHaveLength(1);
  });

  it('[FR-04] archives before publishing to the pipeline', async () => {
    const { handler, calls } = setup();
    const result = await handler.execute({ entries: [valid()] });
    expect(calls).toEqual(['archive', 'pipeline']);
    expect(result.indexing).toBe('queued');
  });

  it('[FR-04] fails with ARCHIVE_UNAVAILABLE and does not publish when the archive fails', async () => {
    const { handler, archive, pipeline, calls } = setup();
    archive.failWith = new Error('s3 down');
    await expect(handler.execute({ entries: [valid()] })).rejects.toMatchObject({ code: 'ARCHIVE_UNAVAILABLE' });
    expect(calls).toEqual(['archive']);
    expect(pipeline.published).toEqual([]);
  });

  it('[FR-05] reports deferred indexing and logs a warning when the pipeline fails', async () => {
    const { handler, pipeline, logger, archive } = setup();
    pipeline.failWith = new Error('ECONNREFUSED');
    const result = await handler.execute({ entries: [valid()] });
    expect(result).toEqual({ accepted: 1, rejected: [], indexing: 'deferred' });
    expect(archive.entries).toHaveLength(1);
    expect(logger.warnings).toHaveLength(1);
  });

  it('[FR-05] reports indexing "none" and touches no store when every entry is rejected', async () => {
    const { handler, calls } = setup();
    const result = await handler.execute({ entries: [{ message: 'x' }] });
    expect(result.indexing).toBe('none');
    expect(result.accepted).toBe(0);
    expect(calls).toEqual([]);
  });
});
