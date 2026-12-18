import type { StreamName } from './types.js';

export interface Frame {
  readonly stream: StreamName;
  readonly payload: Buffer;
}

const HEADER_BYTES = 8;

/** Docker multiplexed log stream (containers without TTY): [stream, 0, 0, 0, size(uint32 BE)] + payload. */
export class DockerStreamDemuxer {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: Frame[] = [];
    while (this.pending.length >= HEADER_BYTES) {
      const size = this.pending.readUInt32BE(4);
      if (this.pending.length < HEADER_BYTES + size) break;
      frames.push({
        stream: this.pending[0] === 2 ? 'stderr' : 'stdout',
        payload: this.pending.subarray(HEADER_BYTES, HEADER_BYTES + size),
      });
      this.pending = this.pending.subarray(HEADER_BYTES + size);
    }
    return frames;
  }
}

export class LineSplitter {
  private rest = '';
  private readonly decoder = new TextDecoder();

  push(payload: Buffer): string[] {
    const text = this.rest + this.decoder.decode(payload, { stream: true });
    const parts = text.split('\n');
    this.rest = parts.pop() ?? '';
    return parts.map((line) => line.replace(/\r$/, '')).filter((line) => line.length > 0);
  }
}

const DOCKER_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2}) /;

export function splitDockerTimestamp(line: string): { timestamp: string | null; text: string } {
  const match = DOCKER_TIMESTAMP.exec(line);
  if (!match) return { timestamp: null, text: line };
  const fraction = (match[2] ?? '.000').slice(0, 4).padEnd(4, '0');
  const date = new Date(`${match[1]}${fraction}${match[3]}`);
  return { timestamp: Number.isNaN(date.getTime()) ? null : date.toISOString(), text: line.slice(match[0].length) };
}
