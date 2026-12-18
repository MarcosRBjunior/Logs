import { MAX_MESSAGE_CHARS } from './parse-line.js';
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

/**
 * Splits a byte stream into lines. A partial line longer than maxChars is emitted as is, so a writer that never
 * sends a newline cannot grow the buffer without bound; parseLine caps the message at the same size anyway.
 */
export class LineSplitter {
  private rest = '';
  private decoder = new TextDecoder();

  constructor(private readonly maxChars: number = MAX_MESSAGE_CHARS) {}

  push(payload: Buffer): string[] {
    const text = this.rest + this.decoder.decode(payload, { stream: true });
    const parts = text.split('\n');
    this.rest = parts.pop() ?? '';
    if (this.rest.length > this.maxChars) {
      parts.push(this.rest);
      this.rest = '';
    }
    return clean(parts);
  }

  /** Returns the trailing partial line (the stream ended without a final newline) and resets the splitter. */
  end(): string[] {
    const text = this.rest + this.decoder.decode();
    this.rest = '';
    this.decoder = new TextDecoder();
    return clean([text]);
  }
}

const clean = (lines: readonly string[]): string[] => lines.map((line) => line.replace(/\r$/, '')).filter((line) => line.length > 0);

const DOCKER_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2}) /;

export function splitDockerTimestamp(line: string): { timestamp: string | null; text: string } {
  const match = DOCKER_TIMESTAMP.exec(line);
  if (!match) return { timestamp: null, text: line };
  const fraction = (match[2] ?? '.000').slice(0, 4).padEnd(4, '0');
  const date = new Date(`${match[1]}${fraction}${match[3]}`);
  return { timestamp: Number.isNaN(date.getTime()) ? null : date.toISOString(), text: line.slice(match[0].length) };
}
