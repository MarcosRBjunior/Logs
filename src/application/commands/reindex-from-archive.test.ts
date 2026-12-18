import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { FixedClock, InMemoryLogArchive, InMemoryLogIndexMaintenance, InMemoryLogPipeline, SpyLogger } from '../../../test/fakes/ports.js';
import { ReindexFromArchiveHandler } from './reindex-from-archive.js';

const NOW = new Date('2026-12-16T12:00:00.000Z');

function setup() {
  const calls: string[] = [];
  const archive = new InMemoryLogArchive(calls);
  const pipeline = new InMemoryLogPipeline(calls);
  const index = new InMemoryLogIndexMaintenance(calls);
  const logger = new SpyLogger();
  const handler = new ReindexFromArchiveHandler({ archive, pipeline, index, clock: new FixedClock(NOW), logger });
  return { calls, archive, pipeline, index, logger, handler };
}

describe('ReindexFromArchiveHandler', () => {
  it('[FR-08] republishes a day partition in batches of 500, preserving ids', async () => {
    const { archive, pipeline, handler } = setup();
    for (let i = 0; i < 1200; i += 1) archive.entries.push(aLogEntry({ id: `e${i}`, now: new Date('2026-12-15T10:00:00.000Z') }));
    archive.entries.push(aLogEntry({ id: 'other-day', now: new Date('2026-12-16T10:00:00.000Z') }));

    const result = await handler.execute({ date: '2026-12-15' });

    expect(result).toEqual({ republished: 1200 });
    expect(pipeline.published.map((batch) => batch.length)).toEqual([500, 500, 200]);
    expect(pipeline.published.flat().map((e) => e.id)).toEqual(Array.from({ length: 1200 }, (_, i) => `e${i}`));
  });

  it('[FR-08] publishes nothing for an empty partition', async () => {
    const { pipeline, handler } = setup();
    expect(await handler.execute({ date: '2026-12-15' })).toEqual({ republished: 0 });
    expect(pipeline.published).toEqual([]);
  });

  it.each(['2026-13-01', '16/12/2026', '2026-02-30', ''])('[FR-08] rejects invalid date "%s"', async (date) => {
    await expect(setup().handler.execute({ date })).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
  });

  it('[FR-08] fails with PIPELINE_UNAVAILABLE when publishing a later batch fails', async () => {
    const { archive, pipeline, handler } = setup();
    for (let i = 0; i < 700; i += 1) archive.entries.push(aLogEntry({ id: `e${i}`, now: new Date('2026-12-15T10:00:00.000Z') }));
    pipeline.failAfterBatches = 1;
    await expect(handler.execute({ date: '2026-12-15' })).rejects.toMatchObject({ code: 'PIPELINE_UNAVAILABLE' });
    expect(pipeline.published.map((batch) => batch.length)).toEqual([500]);
  });

  it('[FR-08] fails with ARCHIVE_UNAVAILABLE when the archive cannot be read', async () => {
    const { archive, pipeline, handler } = setup();
    archive.readFailWith = new Error('s3 down');
    await expect(handler.execute({ date: '2026-12-15' })).rejects.toMatchObject({ code: 'ARCHIVE_UNAVAILABLE' });
    expect(pipeline.published).toEqual([]);
  });

  it.each(['2026-12-16', '2026-12-17', '2027-01-01'])('[FR-08] refuses %s because that day is still open', async (date) => {
    const { handler, calls } = setup();
    await expect(handler.execute({ date })).rejects.toMatchObject({ code: 'INVALID_COMMAND', message: expect.stringContaining('still open') });
    expect(calls).toEqual([]);
  });

  it('[FR-08] purges the day from the read model before republishing it', async () => {
    const { archive, index, handler, calls, logger } = setup();
    archive.entries.push(aLogEntry({ id: 'e1', now: new Date('2026-12-15T10:00:00.000Z') }));
    index.purgedCount = 7;
    expect(await handler.execute({ date: '2026-12-15' })).toEqual({ republished: 1 });
    expect(index.purgedDays).toEqual(['2026-12-15']);
    expect(calls).toEqual(['purge', 'archive.read', 'pipeline']);
    expect(logger.infos).toEqual([{ obj: { date: '2026-12-15', purged: 7, republished: 1, skipped: 0 }, msg: expect.stringContaining('reindex') }]);
  });

  it('[FR-08] fails with READ_MODEL_UNAVAILABLE and publishes nothing when the purge fails', async () => {
    const { archive, pipeline, index, handler } = setup();
    archive.entries.push(aLogEntry({ id: 'e1', now: new Date('2026-12-15T10:00:00.000Z') }));
    index.failWith = new Error('es down');
    await expect(handler.execute({ date: '2026-12-15' })).rejects.toMatchObject({ code: 'READ_MODEL_UNAVAILABLE' });
    expect(pipeline.published).toEqual([]);
  });

  it('[FR-08] skips corrupt archive lines, republishes every valid line and reports how many were skipped', async () => {
    const { archive, pipeline, handler, logger } = setup();
    for (let i = 0; i < 600; i += 1) archive.entries.push(aLogEntry({ id: `e${i}`, now: new Date('2026-12-15T10:00:00.000Z') }));
    archive.corrupt.push(
      { before: 0, location: { object: 'logs/dt=2026-12-15/source=url1/a.ndjson.gz', line: 3 }, reason: 'not JSON' },
      { before: 550, location: { object: 'logs/dt=2026-12-15/source=url1/b.ndjson.gz', line: 9 }, reason: 'level is not a known log level' },
    );

    const result = await handler.execute({ date: '2026-12-15' });

    expect(result).toEqual({ republished: 600, skipped: 2 });
    expect(pipeline.published.flat().map((e) => e.id)).toEqual(Array.from({ length: 600 }, (_, i) => `e${i}`));
    expect(logger.warnings).toEqual([
      {
        obj: { date: '2026-12-15', object: 'logs/dt=2026-12-15/source=url1/a.ndjson.gz', line: 3, reason: 'not JSON' },
        msg: 'corrupt archive line skipped',
      },
      {
        obj: { date: '2026-12-15', object: 'logs/dt=2026-12-15/source=url1/b.ndjson.gz', line: 9, reason: 'level is not a known log level' },
        msg: 'corrupt archive line skipped',
      },
    ]);
    expect(logger.infos.at(-1)?.obj).toMatchObject({ republished: 600, skipped: 2 });
  });

  it('[FR-08] keeps ARCHIVE_UNAVAILABLE for storage failures in the middle of the partition', async () => {
    const { archive, pipeline, handler } = setup();
    for (let i = 0; i < 600; i += 1) archive.entries.push(aLogEntry({ id: `e${i}`, now: new Date('2026-12-15T10:00:00.000Z') }));
    archive.readFailAfter = 550;
    archive.readFailWith = new Error('connection reset');
    await expect(handler.execute({ date: '2026-12-15' })).rejects.toMatchObject({ code: 'ARCHIVE_UNAVAILABLE' });
    expect(pipeline.published.map((batch) => batch.length)).toEqual([500]);
  });
});
