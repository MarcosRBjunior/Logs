import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { InMemoryLogArchive, InMemoryLogPipeline } from '../../../test/fakes/ports.js';
import { ReindexFromArchiveHandler } from './reindex-from-archive.js';

function setup() {
  const archive = new InMemoryLogArchive();
  const pipeline = new InMemoryLogPipeline();
  return { archive, pipeline, handler: new ReindexFromArchiveHandler({ archive, pipeline }) };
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
});
