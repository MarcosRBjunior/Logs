import type { Client } from '@elastic/elasticsearch';
import type { LogIndexMaintenance } from '../../application/ports/log-index-maintenance.js';
import { DATA_STREAM } from './schema.js';

const DAY_MS = 86_400_000;

/** How long a purge may run before the reindex gives up on it; deleting a busy day can take minutes. */
export const DEFAULT_PURGE_DEADLINE_MS = 10 * 60_000;
export const DEFAULT_PURGE_POLL_INTERVAL_MS = 1_000;

export interface ElasticsearchLogIndexMaintenanceOptions {
  /** Overall budget for the delete_by_query task, from start to completion. */
  readonly purgeDeadlineMs?: number;
  /** Pause between two task status checks. */
  readonly pollIntervalMs?: number;
  /** Injected in tests to run the polling in virtual time. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The purge task failed, finished with failures, or did not finish before the deadline. */
export class PurgeFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PurgeFailedError';
  }
}

interface DeleteByQueryTaskResult {
  readonly deleted?: number;
  readonly failures?: readonly unknown[];
}

export class ElasticsearchLogIndexMaintenance implements LogIndexMaintenance {
  private readonly deadlineMs: number;
  private readonly pollIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly client: Client,
    private readonly index: string = DATA_STREAM,
    options: ElasticsearchLogIndexMaintenanceOptions = {},
  ) {
    this.deadlineMs = options.purgeDeadlineMs ?? DEFAULT_PURGE_DEADLINE_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_PURGE_POLL_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * delete_by_query spans every backing index of the data stream, which is what a cross-rollover rebuild needs.
   * It runs as a background task that is polled, so its duration is bounded by the purge deadline and not by the
   * client's HTTP timeout. A task still running at the deadline is cancelled, so a rerun does not overlap with it.
   */
  async purgeReceivedOn(date: string): Promise<number> {
    const start = new Date(`${date}T00:00:00.000Z`);
    const startedAt = this.now();
    const { task } = await this.client.deleteByQuery({
      index: this.index,
      ignore_unavailable: true,
      allow_no_indices: true,
      // A document updated while the purge runs is skipped, not a reason to abort the whole purge.
      conflicts: 'proceed',
      refresh: true,
      wait_for_completion: false,
      query: { range: { received_at: { gte: start.toISOString(), lt: new Date(start.getTime() + DAY_MS).toISOString() } } },
    });
    if (task === undefined) throw new PurgeFailedError(`purge of ${date} did not return a task id`);
    const taskId = String(task);

    for (;;) {
      const status = await this.client.tasks.get({ task_id: taskId });
      if (status.completed) {
        if (status.error) throw new PurgeFailedError(`purge of ${date} (task ${taskId}) failed: ${JSON.stringify(status.error)}`);
        const result = (status.response ?? {}) as DeleteByQueryTaskResult;
        if (result.failures && result.failures.length > 0) {
          throw new PurgeFailedError(`purge of ${date} (task ${taskId}) finished with ${result.failures.length} failures`);
        }
        return result.deleted ?? 0;
      }
      const remaining = this.deadlineMs - (this.now() - startedAt);
      if (remaining <= 0) {
        await this.client.tasks.cancel({ task_id: taskId }).catch(() => undefined);
        throw new PurgeFailedError(`purge of ${date} (task ${taskId}) did not finish within ${this.deadlineMs} ms`);
      }
      await this.sleep(Math.min(this.pollIntervalMs, remaining));
    }
  }
}
