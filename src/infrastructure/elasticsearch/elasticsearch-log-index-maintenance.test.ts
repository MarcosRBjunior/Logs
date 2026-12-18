import type { Client } from '@elastic/elasticsearch';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PURGE_DEADLINE_MS, ElasticsearchLogIndexMaintenance, PurgeFailedError } from './elasticsearch-log-index-maintenance.js';

type TaskAnswer = { completed: boolean; response?: Record<string, unknown>; error?: Record<string, unknown> };

/** Scripted delete_by_query task: deleteByQuery returns a task id, tasks.get walks the given answers. */
function fakeClient(answers: TaskAnswer[]) {
  const calls = { deleteByQuery: [] as Record<string, unknown>[], get: [] as Record<string, unknown>[], cancel: [] as Record<string, unknown>[] };
  const client = {
    deleteByQuery: async (params: Record<string, unknown>) => {
      calls.deleteByQuery.push(params);
      return { task: 'node-1:42' };
    },
    tasks: {
      get: async (params: Record<string, unknown>) => {
        calls.get.push(params);
        const next = answers.length > 1 ? answers.shift() : answers[0];
        return { task: {}, ...next };
      },
      cancel: async (params: Record<string, unknown>) => {
        calls.cancel.push(params);
        return {};
      },
    },
  } as unknown as Client;
  return { client, calls };
}

/** Virtual time: sleep advances the clock instead of waiting. */
function virtualTime() {
  let now = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

const running: TaskAnswer = { completed: false };
const done = (deleted: number, failures: unknown[] = []): TaskAnswer => ({ completed: true, response: { deleted, failures } });

describe('ElasticsearchLogIndexMaintenance.purgeReceivedOn', () => {
  it('[FR-08] starts delete_by_query as a background task over [day, day + 1) of received_at', async () => {
    const { client, calls } = fakeClient([done(3)]);
    await expect(new ElasticsearchLogIndexMaintenance(client, undefined, virtualTime()).purgeReceivedOn('2026-12-10')).resolves.toBe(3);
    expect(calls.deleteByQuery).toEqual([
      expect.objectContaining({
        index: 'logs-aggregator-default',
        conflicts: 'proceed',
        refresh: true,
        wait_for_completion: false,
        query: { range: { received_at: { gte: '2026-12-10T00:00:00.000Z', lt: '2026-12-11T00:00:00.000Z' } } },
      }),
    ]);
    expect(calls.get).toEqual([{ task_id: 'node-1:42' }]);
  });

  it('[FR-08] polls the task at the configured interval until it completes', async () => {
    const { client, calls } = fakeClient([running, running, done(7)]);
    const time = virtualTime();
    const maintenance = new ElasticsearchLogIndexMaintenance(client, 'other', { pollIntervalMs: 250, ...time });
    await expect(maintenance.purgeReceivedOn('2026-12-10')).resolves.toBe(7);
    expect(calls.deleteByQuery[0]?.index).toBe('other');
    expect(calls.get).toHaveLength(3);
    expect(time.sleeps).toEqual([250, 250]);
    expect(calls.cancel).toEqual([]);
  });

  it('[FR-08] reports 0 when the completed task carries no count', async () => {
    const { client } = fakeClient([{ completed: true, response: {} }]);
    await expect(new ElasticsearchLogIndexMaintenance(client, undefined, virtualTime()).purgeReceivedOn('2026-12-10')).resolves.toBe(0);
  });

  it.each<[string, TaskAnswer]>([
    ['an error', { completed: true, error: { type: 'search_phase_execution_exception', reason: 'all shards failed' } }],
    ['bulk failures', done(2, [{ cause: { type: 'es_rejected_execution_exception' } }])],
  ])('[FR-08] fails when the task finishes with %s', async (_label, answer) => {
    const { client } = fakeClient([answer]);
    await expect(new ElasticsearchLogIndexMaintenance(client, undefined, virtualTime()).purgeReceivedOn('2026-12-10')).rejects.toBeInstanceOf(
      PurgeFailedError,
    );
  });

  it('[FR-08] gives up at the deadline and cancels the task so a rerun does not overlap with it', async () => {
    const { client, calls } = fakeClient([running]);
    const time = virtualTime();
    const maintenance = new ElasticsearchLogIndexMaintenance(client, undefined, { purgeDeadlineMs: 1_000, pollIntervalMs: 300, ...time });
    await expect(maintenance.purgeReceivedOn('2026-12-10')).rejects.toThrow(
      new PurgeFailedError('purge of 2026-12-10 (task node-1:42) did not finish within 1000 ms'),
    );
    expect(time.now()).toBeLessThanOrEqual(1_000);
    expect(calls.cancel).toEqual([{ task_id: 'node-1:42' }]);
  });

  it('[FR-08] still reports the deadline when cancelling the task fails', async () => {
    const { client } = fakeClient([running]);
    (client.tasks as unknown as { cancel: () => Promise<never> }).cancel = async () => {
      throw new Error('cancel failed');
    };
    const maintenance = new ElasticsearchLogIndexMaintenance(client, undefined, { purgeDeadlineMs: 100, pollIntervalMs: 100, ...virtualTime() });
    await expect(maintenance.purgeReceivedOn('2026-12-10')).rejects.toThrow(/did not finish within 100 ms/);
  });

  it('[FR-08] defaults to a deadline of about ten minutes', () => {
    expect(DEFAULT_PURGE_DEADLINE_MS).toBe(600_000);
  });
});
