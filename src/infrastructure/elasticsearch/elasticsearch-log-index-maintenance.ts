import type { Client } from '@elastic/elasticsearch';
import type { LogIndexMaintenance } from '../../application/ports/log-index-maintenance.js';
import { DATA_STREAM } from './schema.js';

const DAY_MS = 86_400_000;

export class ElasticsearchLogIndexMaintenance implements LogIndexMaintenance {
  constructor(
    private readonly client: Client,
    private readonly index: string = DATA_STREAM,
  ) {}

  /** delete_by_query spans every backing index of the data stream, which is what a cross-rollover rebuild needs. */
  async purgeReceivedOn(date: string): Promise<number> {
    const start = new Date(`${date}T00:00:00.000Z`);
    const response = await this.client.deleteByQuery({
      index: this.index,
      ignore_unavailable: true,
      allow_no_indices: true,
      conflicts: 'proceed',
      refresh: true,
      query: { range: { received_at: { gte: start.toISOString(), lt: new Date(start.getTime() + DAY_MS).toISOString() } } },
    });
    return response.deleted ?? 0;
  }
}
