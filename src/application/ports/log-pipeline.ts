import type { LogEntry } from '../../domain/log/log-entry.js';

/** Feeds the read-model projection (Logstash → Elasticsearch). At-least-once. */
export interface LogPipeline {
  publish(entries: readonly LogEntry[]): Promise<void>;
}
