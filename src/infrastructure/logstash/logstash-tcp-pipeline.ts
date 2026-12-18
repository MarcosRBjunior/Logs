import { connect } from 'node:net';
import type { LogPipeline } from '../../application/ports/log-pipeline.js';
import type { LogEntry } from '../../domain/log/log-entry.js';
import { toLogDocument } from '../serialization/log-document.js';

export interface LogstashTcpOptions {
  readonly host: string;
  readonly port: number;
  readonly timeoutMs?: number;
}

/** Logstash `tcp` input with `json_lines` codec. One short-lived connection per batch. */
export class LogstashTcpPipeline implements LogPipeline {
  constructor(private readonly opts: LogstashTcpOptions) {}

  async publish(entries: readonly LogEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const payload = `${entries.map((entry) => JSON.stringify(toLogDocument(entry))).join('\n')}\n`;

    await new Promise<void>((resolve, reject) => {
      const socket = connect({ host: this.opts.host, port: this.opts.port });
      socket.setTimeout(this.opts.timeoutMs ?? 5_000, () => socket.destroy(new Error('Logstash connection timed out')));
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.end(payload, () => resolve());
      });
    });
  }
}
