import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, describe, expect, it } from 'vitest';
import { ShipperService } from '../core/shipper-service.js';
import type { ShipperEntry } from '../core/types.js';
import { DockerClient } from './docker-client.js';

const silent = { info: () => {}, warn: () => {}, error: () => {} };
let container: StartedTestContainer | undefined;
let service: ShipperService | undefined;

afterAll(async () => {
  await service?.stop();
  await container?.stop();
});

describe('shipper against the real Docker Engine', () => {
  it('[FR-11] ships stdout and stderr of a labeled container started after the shipper', async () => {
    const emitted: ShipperEntry[] = [];
    service = new ShipperService({ docker: new DockerClient(), emit: (e) => emitted.push(e), logger: silent, pollIntervalMs: 500 });
    await service.start();

    container = await new GenericContainer('alpine:3.20')
      .withLabels({ 'logs.aggregator.source': 'it-shipper', 'logs.aggregator.type': 'application' })
      .withCommand(['sh', '-c', `echo '{"level":50,"msg":"boom"}'; echo 'plain warning here' 1>&2; sleep 60`])
      .start();

    const deadline = Date.now() + 20_000;
    const mine = () => emitted.filter((e) => e.source.name === 'it-shipper');
    while (mine().length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));

    expect(mine()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ level: 'error', message: 'boom', source: { type: 'application', name: 'it-shipper' } }),
        expect.objectContaining({ level: 'warn', message: 'plain warning here' }),
      ]),
    );
  });
});
