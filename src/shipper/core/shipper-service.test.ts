import { describe, expect, it } from 'vitest';
import { type ContainerSummary, type DockerPort, ShipperService, toSourceRef } from './shipper-service.js';
import { frame } from './test-helpers.js';
import type { ShipperEntry } from './types.js';

interface Follow {
  readonly id: string;
  readonly since: number;
  readonly onChunk: (chunk: Buffer) => void;
  readonly signal: AbortSignal;
  readonly end: () => void;
}

class FakeDocker implements DockerPort {
  containers: ContainerSummary[] = [];
  listError: Error | null = null;
  readonly follows: Follow[] = [];
  async listLabeled(): Promise<ContainerSummary[]> {
    if (this.listError) throw this.listError;
    return this.containers;
  }
  followLogs(id: string, since: number, onChunk: (chunk: Buffer) => void, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      this.follows.push({ id, since, onChunk, signal, end: resolve });
      signal.addEventListener('abort', () => resolve());
    });
  }
}

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const NOW = new Date('2026-12-16T12:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const pg: ContainerSummary = { id: 'c1', running: true, labels: { 'logs.aggregator.source': 'Livraria-DB', 'logs.aggregator.type': 'database' } };

function setup() {
  const docker = new FakeDocker();
  const emitted: ShipperEntry[] = [];
  const service = new ShipperService({ docker, emit: (e) => emitted.push(e), logger: silent, pollIntervalMs: 60_000, now: () => NOW });
  return { docker, emitted, service };
}

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

describe('toSourceRef', () => {
  it('[FR-11] reads name and type labels, defaulting the type to application', () => {
    expect(toSourceRef({ 'logs.aggregator.source': 'API' })).toEqual({ type: 'application', name: 'api' });
    expect(toSourceRef({ 'logs.aggregator.source': 'db', 'logs.aggregator.type': 'database' })).toEqual({ type: 'database', name: 'db' });
    expect(toSourceRef({ 'logs.aggregator.source': 'has space' })).toBeNull();
  });
});

describe('ShipperService', () => {
  it('[FR-11] follows labeled containers and emits parsed entries with their source', async () => {
    const { docker, emitted, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(2, '2026-12-16T12:00:01.500000000Z 2026-12-16 12:00:01.500 UTC [7] ERROR:  boom\n'));
    expect(emitted).toEqual([
      {
        timestamp: '2026-12-16T12:00:01.500Z',
        level: 'error',
        source: { type: 'database', name: 'livraria-db' },
        message: '2026-12-16 12:00:01.500 UTC [7] ERROR:  boom',
      },
    ]);
    await service.stop();
  });

  it('[FR-11] starts at the shipper start time for containers found on the first poll and at 0 for later ones', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.containers = [pg, { id: 'c2', running: true, labels: { 'logs.aggregator.source': 'mapp-api', 'logs.aggregator.type': 'web' } }];
    await service.poll();
    expect(docker.follows.map((f) => [f.id, f.since])).toEqual([
      ['c1', NOW_SECONDS],
      ['c2', 0],
    ]);
    await service.stop();
  });

  it('[FR-11] does not follow the same container twice and skips containers with invalid labels', async () => {
    const { docker, service } = setup();
    docker.containers = [pg, { id: 'bad', running: true, labels: { 'logs.aggregator.source': '!!' } }];
    await service.start();
    await service.poll();
    expect(docker.follows.map((f) => f.id)).toEqual(['c1']);
    await service.stop();
  });

  it('[FR-11] resumes from the last seen second when a container comes back', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(1, '2026-12-16T12:05:00.000000000Z LOG:  checkpoint\n'));
    docker.follows[0]?.end();
    await flushMicrotasks();
    await service.poll();
    expect(docker.follows[1]?.since).toBe(Math.floor(Date.parse('2026-12-16T12:05:00Z') / 1000));
    await service.stop();
  });

  it('[FR-11] does not follow a stopped container, and resumes from its last seen second when it runs again', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(1, '2026-12-16T12:05:00.000000000Z LOG:  shutting down\n'));
    docker.follows[0]?.end();
    await flushMicrotasks();
    docker.containers = [{ ...pg, running: false }];
    await service.poll();
    expect(docker.follows).toHaveLength(1);
    docker.containers = [pg];
    await service.poll();
    expect(docker.follows[1]?.since).toBe(Math.floor(Date.parse('2026-12-16T12:05:00Z') / 1000));
    await service.stop();
  });

  it('[FR-11] forgets the last seen second of a container once Docker no longer lists it (removed)', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(1, '2026-12-16T12:05:00.000000000Z LOG:  shutting down\n'));
    docker.follows[0]?.end();
    await flushMicrotasks();
    docker.containers = [];
    await service.poll();
    docker.containers = [pg]; // only reachable in a test: Docker never reuses an id
    await service.poll();
    expect(docker.follows[1]?.since).toBe(0);
    await service.stop();
  });

  it('[FR-11] keeps the last seen seconds when listing fails', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(1, '2026-12-16T12:05:00.000000000Z LOG:  shutting down\n'));
    docker.follows[0]?.end();
    await flushMicrotasks();
    docker.listError = new Error('socket gone');
    await service.poll();
    docker.listError = null;
    await service.poll();
    expect(docker.follows[1]?.since).toBe(Math.floor(Date.parse('2026-12-16T12:05:00Z') / 1000));
    await service.stop();
  });

  it('[FR-11] emits the trailing partial line when a log stream ends', async () => {
    const { docker, emitted, service } = setup();
    docker.containers = [pg];
    await service.start();
    docker.follows[0]?.onChunk(frame(1, '2026-12-16T12:00:02.000000000Z last words without newline'));
    expect(emitted).toEqual([]);
    docker.follows[0]?.end();
    await flushMicrotasks();
    expect(emitted).toEqual([expect.objectContaining({ message: 'last words without newline', timestamp: '2026-12-16T12:00:02.000Z' })]);
    await service.stop();
  });

  it('[FR-11] keeps running when Docker cannot list containers', async () => {
    const { docker, service } = setup();
    docker.listError = new Error('socket gone');
    await expect(service.start()).resolves.toBeUndefined();
    expect(docker.follows).toEqual([]);
    docker.listError = null;
    docker.containers = [pg];
    await service.poll();
    expect(docker.follows.map((f) => f.id)).toEqual(['c1']);
    await service.stop();
  });

  it('[FR-11] stop aborts every follower', async () => {
    const { docker, service } = setup();
    docker.containers = [pg];
    await service.start();
    await service.stop();
    expect(docker.follows[0]?.signal.aborted).toBe(true);
  });
});
