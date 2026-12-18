import type { Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';

// JSON imports widen literals (colonyApi: number); the manifest is checked when packed.
const manifest = manifestJson as Manifest;

describe('{{id}}', () => {
  it('reports up and serves the greeting', async () => {
    const core = createFakeCore(mod, { manifest, settings: { greeting: 'Hi there' } });
    await core.start();
    expect(core.statuses.at(-1)).toMatchObject({ state: 'up' });
    expect(await core.widget('greeting')).toMatchObject({ text: 'Hi there' });
  });

  it('serves mock data in mock mode', async () => {
    const core = createFakeCore(mod, { manifest, mock: true });
    expect(await core.widget('greeting')).toMatchObject({ text: 'Hello from mock data' });
  });
});
