import { type AddressInfo, createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { aLogEntry } from '../../../test/builders/log-entry.builder.js';
import { toLogDocument } from '../serialization/log-document.js';
import { LogstashTcpPipeline } from './logstash-tcp-pipeline.js';

async function startCollector() {
  let resolveReceived!: (payload: string) => void;
  const received = new Promise<string>((resolve) => {
    resolveReceived = resolve;
  });
  const server = createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
    });
    socket.on('end', () => resolveReceived(buffer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { port, received, close };
}

describe('LogstashTcpPipeline', () => {
  it('[FR-05] sends one canonical JSON document per line', async () => {
    const collector = await startCollector();
    const first = aLogEntry({ id: 'a' });
    const second = aLogEntry({ id: 'b', level: 'error' });

    await new LogstashTcpPipeline({ host: '127.0.0.1', port: collector.port }).publish([first, second]);

    const lines = (await collector.received).trimEnd().split('\n').map((line) => JSON.parse(line));
    expect(lines).toEqual([toLogDocument(first), toLogDocument(second)]);
    await collector.close();
  });

  it('[FR-05] rejects when Logstash is unreachable', async () => {
    const collector = await startCollector();
    await collector.close();
    await expect(new LogstashTcpPipeline({ host: '127.0.0.1', port: collector.port }).publish([aLogEntry()])).rejects.toThrow();
  });

  it('does not open a connection for an empty batch', async () => {
    await expect(new LogstashTcpPipeline({ host: '127.0.0.1', port: 1 }).publish([])).resolves.toBeUndefined();
  });
});
