import type { Client } from '@elastic/elasticsearch';

export const DATA_STREAM = 'logs-aggregator-default';
export const INDEX_TEMPLATE = 'logs-aggregator';
export const ILM_POLICY = 'logs-aggregator-policy';

/** Idempotent: safe to run at every boot. Must run before Logstash writes the first document. */
export async function ensureSchema(client: Client, opts: { readonly hotRetentionDays: number }): Promise<void> {
  await client.ilm.putLifecycle({
    name: ILM_POLICY,
    policy: {
      phases: {
        hot: { actions: { rollover: { max_age: '1d', max_primary_shard_size: '25gb' } } },
        delete: { min_age: `${opts.hotRetentionDays}d`, actions: { delete: {} } },
      },
    },
  });

  await client.indices.putIndexTemplate({
    name: INDEX_TEMPLATE,
    index_patterns: ['logs-aggregator-*'],
    data_stream: {},
    priority: 200, // above the built-in logs-*-* template (100)
    template: {
      settings: { 'index.lifecycle.name': ILM_POLICY, number_of_shards: 1 },
      mappings: {
        dynamic: false,
        properties: {
          '@timestamp': { type: 'date' },
          log_id: { type: 'keyword' },
          received_at: { type: 'date' },
          level: { type: 'keyword' },
          source: { properties: { type: { type: 'keyword' }, name: { type: 'keyword' } } },
          message: { type: 'text' },
          trace_id: { type: 'keyword' },
          // Values above ignore_above stay in _source but are not indexed. Without it, a single value longer than
          // Lucene's 32 KiB term limit makes ES reject the whole document, and Logstash drops it.
          attributes: { type: 'flattened', ignore_above: 8191 },
          truncated: { type: 'boolean' },
        },
      },
    },
  });
}
