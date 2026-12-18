import { request } from 'node:http';
import type { ContainerSummary, DockerPort } from '../core/shipper-service.js';

const FOLLOWABLE_STATES: ReadonlySet<string> = new Set(['running', 'paused', 'restarting']);

/** Minimal Docker Engine API client over the unix socket (no SDK). Containers must not use `tty: true`. */
export class DockerClient implements DockerPort {
  constructor(private readonly socketPath = '/var/run/docker.sock') {}

  /** all=1 also lists stopped containers, so the service can tell a stopped container from a removed one. */
  async listLabeled(label: string): Promise<ContainerSummary[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
    const containers = (await this.getJson(`/containers/json?all=1&filters=${filters}`)) as {
      Id: string;
      Labels?: Record<string, string>;
      State?: string;
    }[];
    // Paused and restarting containers were listed without all=1 too; their log stream can still be followed.
    return containers.map((c) => ({ id: c.Id, labels: c.Labels ?? {}, running: FOLLOWABLE_STATES.has(c.State ?? '') }));
  }

  followLogs(id: string, sinceSeconds: number, onChunk: (chunk: Buffer) => void, signal: AbortSignal): Promise<void> {
    const path = `/containers/${encodeURIComponent(id)}/logs?follow=1&stdout=1&stderr=1&timestamps=1&since=${Math.floor(sinceSeconds)}`;
    return new Promise((resolve, reject) => {
      const settleError = (err: unknown) => (signal.aborted ? resolve() : reject(err));
      const req = request({ socketPath: this.socketPath, path, method: 'GET', signal }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`docker logs for ${id} answered ${res.statusCode}`));
          return;
        }
        res.on('data', (chunk: Buffer) => onChunk(chunk));
        res.on('end', () => resolve());
        res.on('error', settleError);
      });
      req.on('error', settleError);
      req.end();
    });
  }

  private getJson(path: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: this.socketPath, path, method: 'GET' }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`docker ${path} answered ${res.statusCode}: ${data}`));
            return;
          }
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      });
      req.on('error', reject);
      req.end();
    });
  }
}
