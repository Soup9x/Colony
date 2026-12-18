import type { Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';

// JSON imports widen literals (colonyApi: number); the manifest is checked when packed.
const manifest = manifestJson as Manifest;
const devices = [
  {
    id: 3,
    name: 'NAS',
    address: '192.168.1.10',
    icon: null,
    tags: [],
    parentId: null,
    typeId: null,
    fields: {},
  },
];

describe('apps tile', () => {
  it('checks the address (or checkUrl) through the core and reports timings', async () => {
    const core = createFakeCore(mod, {
      manifest,
      devices,
      checks: (url) =>
        url.includes('down') ? { state: 'down', reason: 'Connection refused' } : {},
    });
    expect(
      await core.widget('tile', { name: 'Sonarr', url: 'https://sonarr.example.com', ping: true }),
    ).toMatchObject({ check: { state: 'up', httpStatus: 200, connectMs: 1 }, device: null });
    expect(
      await core.widget('tile', {
        name: 'Sonarr',
        url: 'https://sonarr.example.com',
        checkUrl: 'http://down.lan:8989',
        deviceId: 3,
      }),
    ).toMatchObject({
      check: { state: 'down', reason: 'Connection refused' },
      device: { id: 3, name: 'NAS', address: '192.168.1.10' },
    });
  });

  it("doesn't check when the dot and the time are off", async () => {
    const core = createFakeCore(mod, { manifest });
    expect(
      await core.widget('tile', { name: 'Docs', url: 'https://docs.lan', status: false }),
    ).toEqual({ check: null, device: null, integration: null });
  });

  it('shows a linked integration and its health', async () => {
    const core = createFakeCore(mod, { manifest });
    const data = await core.widget(
      'tile',
      { name: 'Sonarr', url: 'http://sonarr.lan', status: false },
      {
        id: 4,
        type: 'sonarr.server',
        name: 'Sonarr on NAS',
        config: {},
        secrets: {},
        status: { state: 'degraded', reason: 'Queue stuck' },
      },
    );
    expect(data).toMatchObject({
      integration: { name: 'Sonarr on NAS', state: 'degraded', reason: 'Queue stuck' },
    });
  });

  it('serves fixtures in mock mode', async () => {
    const core = createFakeCore(mod, { manifest, mock: true });
    expect(await core.widget('tile', { name: 'X', url: 'http://x.lan' })).toMatchObject({
      check: { state: 'up' },
    });
  });
});
