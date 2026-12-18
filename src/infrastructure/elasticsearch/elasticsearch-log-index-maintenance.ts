import type { Client } from '@elastic/elasticsearch';
import type { LogIndexMaintenance } from '../../application/ports/log-index-maintenance.js';
import { DATA_STREAM } from './schema.js';

const DAY_MS = 86_400_000;

/** A whole day of documents can take minutes to delete; the client's 30 s default would abort the purge mid-way. */
export const DEFAULT_PURGE_TIMEOUT_MS = 10 * 60_000;

export interface ElasticsearchLogIndexMaintenanceOptions {
  /** HTTP timeout of the delete_by_query request only; every other request keeps the client default. */
  readonly purgeTimeoutMs?: number;
}

export class ElasticsearchLogIndexMaintenance implements LogIndexMaintenance {
  constructor(
    private readonly client: Client,
    private readonly index: string = DATA_STREAM,
    private readonly options: ElasticsearchLogIndexMaintenanceOptions = {},
  ) {}

  /** delete_by_query spans every backing index of the data stream, which is what a cross-rollover rebuild needs. */
  async purgeReceivedOn(date: string): Promise<number> {
    const start = new Date(`${date}T00:00:00.000Z`);
    const response = await this.client.deleteByQuery(
      {
        index: this.index,
        ignore_unavailable: true,
        allow_no_indices: true,
        // A document updated while the purge runs is skipped, not a reason to abort the whole purge.
        conflicts: 'proceed',
        refresh: true,
        query: { range: { received_at: { gte: start.toISOString(), lt: new Date(start.getTime() + DAY_MS).toISOString() } } },
      },
      { requestTimeout: this.options.purgeTimeoutMs ?? DEFAULT_PURGE_TIMEOUT_MS },
    );
    return response.deleted ?? 0;
  }
}
