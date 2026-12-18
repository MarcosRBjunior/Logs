import { DockerStreamDemuxer, LineSplitter, splitDockerTimestamp } from './docker-stream.js';
import { parseLine } from './parse-line.js';
import { SOURCE_TYPES, type ShipperEntry, type SourceRef, type SourceType, type StreamName } from './types.js';

export const SOURCE_LABEL = 'logs.aggregator.source';
export const TYPE_LABEL = 'logs.aggregator.type';
const SOURCE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface ContainerSummary {
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
  /** False for a created, exited or dead container: it is still listed, so its resume point is kept. */
  readonly running: boolean;
}

export interface DockerPort {
  /** Every labeled container that exists, running or not. */
  listLabeled(label: string): Promise<ContainerSummary[]>;
  followLogs(id: string, sinceSeconds: number, onChunk: (chunk: Buffer) => void, signal: AbortSignal): Promise<void>;
}

export interface ShipperLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ShipperServiceDeps {
  readonly docker: DockerPort;
  readonly emit: (entry: ShipperEntry) => void;
  readonly logger: ShipperLogger;
  readonly pollIntervalMs: number;
  readonly now?: () => Date;
}

export function toSourceRef(labels: Readonly<Record<string, string>>): SourceRef | null {
  const name = labels[SOURCE_LABEL]?.trim().toLowerCase() ?? '';
  if (!SOURCE_NAME_PATTERN.test(name)) return null;
  const rawType = labels[TYPE_LABEL]?.trim().toLowerCase() ?? '';
  const type: SourceType = (SOURCE_TYPES as readonly string[]).includes(rawType) ? (rawType as SourceType) : 'application';
  return { type, name };
}

/** Discovers labeled containers and turns their log streams into entries. Delivery is the caller's job (emit). */
export class ShipperService {
  private readonly active = new Map<string, AbortController>();
  private readonly lastSeenSeconds = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAtSeconds = 0;
  private firstPoll = true;

  constructor(private readonly deps: ShipperServiceDeps) {}

  async start(): Promise<void> {
    this.startedAtSeconds = Math.floor(this.now().getTime() / 1000);
    await this.poll();
    this.timer = setInterval(() => void this.poll(), this.deps.pollIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
  }

  async poll(): Promise<void> {
    let containers: ContainerSummary[];
    try {
      containers = await this.deps.docker.listLabeled(SOURCE_LABEL);
    } catch (err) {
      this.deps.logger.warn({ err }, 'could not list containers');
      return;
    }
    // A container Docker no longer lists was removed: its resume point can never be used again. A stopped one stays
    // listed and keeps it, so a restart resumes from the last second seen instead of replaying its whole log.
    const listed = new Set(containers.map((container) => container.id));
    for (const id of this.lastSeenSeconds.keys()) if (!listed.has(id)) this.lastSeenSeconds.delete(id);
    for (const container of containers) {
      if (!container.running || this.active.has(container.id)) continue;
      const source = toSourceRef(container.labels);
      if (!source) {
        this.deps.logger.warn({ id: container.id, labels: container.labels }, 'invalid logs.aggregator labels, container ignored');
        continue;
      }
      const since = this.lastSeenSeconds.get(container.id) ?? (this.firstPoll ? this.startedAtSeconds : 0);
      this.follow(container.id, source, since);
    }
    this.firstPoll = false;
  }

  private follow(id: string, source: SourceRef, since: number): void {
    const controller = new AbortController();
    this.active.set(id, controller);
    const demuxer = new DockerStreamDemuxer();
    const splitters = { stdout: new LineSplitter(), stderr: new LineSplitter() };

    const emitLines = (stream: StreamName, lines: readonly string[]) => {
      for (const line of lines) {
        const { timestamp, text } = splitDockerTimestamp(line);
        if (timestamp) this.lastSeenSeconds.set(id, Math.floor(Date.parse(timestamp) / 1000));
        const entry = parseLine(text, { stream, dockerTimestamp: timestamp, source });
        if (entry) this.deps.emit(entry);
      }
    };
    const onChunk = (chunk: Buffer) => {
      for (const frame of demuxer.push(chunk)) emitLines(frame.stream, splitters[frame.stream].push(frame.payload));
    };
    // A stream that ends (container exited, connection dropped) may leave a last line without a newline.
    // After stop() the delivery is shutting down, so nothing more is emitted then.
    const flushPartialLines = () => {
      if (controller.signal.aborted) return;
      emitLines('stdout', splitters.stdout.end());
      emitLines('stderr', splitters.stderr.end());
    };

    this.deps.logger.info({ id, source: source.name, since }, 'following container logs');
    this.deps.docker
      .followLogs(id, since, onChunk, controller.signal)
      .then(
        () => {
          flushPartialLines();
          this.deps.logger.info({ id, source: source.name }, 'log stream ended');
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          flushPartialLines();
          this.deps.logger.warn({ err, id }, 'log stream failed');
        },
      )
      .finally(() => {
        if (this.active.get(id) === controller) this.active.delete(id);
      });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
