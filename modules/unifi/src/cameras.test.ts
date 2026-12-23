import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import module, { type CameraData } from './backend.ts';
import { forgetCameras } from './cameras.ts';
import { forget } from './unifi.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'unifi.lan';
const API = '/proxy/protect/integration/v1';
const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
const JPEG = '/9j/4AAQ';

let id = 1;
beforeEach(() => {
  forget();
  forgetCameras();
});
const console_ = (config: Record<string, Json> = {}): WidgetIntegration => ({
  id: id++,
  type: 'unifi.console',
  name: 'Home',
  config: { url: `https://${HOST}/protect/dashboard`, ...config },
  secrets: { apiKey: 'local-key-1234' },
});

const CAMERAS = [
  { id: 'b2', name: 'Garage', state: 'DISCONNECTED', type: 'UVC G4 Bullet' },
  { id: 'a1', name: 'Front door', state: 'CONNECTED', type: 'UVC G5 Pro' },
];

/** A recorder: Protect, and no Network application. */
function setup(streams: Record<string, string | null> = {}, protect = true, other = 404) {
  const seen: FakeHttpRequest[] = [];
  const made: Record<string, string | null> = {
    high: null,
    medium: null,
    low: null,
    package: null,
    ...streams,
  };
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [`${HOST}:443`],
    http: (req) => {
      seen.push(req);
      const path = new URL(req.url).pathname;
      if (!protect || !path.startsWith(API)) return { status: other, body: '{}' };
      if (path === `${API}/cameras`) return { body: JSON.stringify(CAMERAS) };
      if (path.endsWith('/snapshot')) return { body: JPEG };
      if (req.method === 'POST') {
        const { qualities } = JSON.parse(req.body!) as { qualities: string[] };
        const now = Object.fromEntries(
          qualities.map((q) => [q, `rtsps://192.168.1.1:7441/${q}Secret?enableSrtp`]),
        );
        Object.assign(made, now);
        return { body: JSON.stringify(now) };
      }
      return { body: JSON.stringify(made) };
    },
  });
  const count = (part: string) => seen.filter((r) => r.url.includes(part)).length;
  return { core, seen, count };
}

describe('a camera', () => {
  it('shows the first camera, or the one chosen by name', async () => {
    const { core, count } = setup();
    const i = console_();
    expect(await core.widget('camera', {}, i)).toEqual({
      camera: {
        id: 'a1',
        name: 'Front door',
        model: 'UVC G5 Pro',
        online: true,
        state: 'connected',
      },
      others: 1,
    });
    const garage = (await core.widget('camera', { camera: 'garage' }, i)) as CameraData;
    expect(garage.camera).toMatchObject({ id: 'b2', online: false, state: 'offline' });
    await expect(core.widget('camera', { camera: 'Attic' }, i)).rejects.toThrow(
      'There is no camera Attic. There is Front door, Garage.',
    );
    expect(count('/cameras')).toBe(1);
    expect(await core.lookup('cameras', 'fro')).toEqual([
      { label: 'Front door', detail: HOST, value: { camera: 'Front door' } },
    ]);
  });

  it('gives still pictures, one for everyone who asks at the same time', async () => {
    const { core, count } = setup();
    const i = console_();
    const ask = () => core.widget('camera', {}, i, { picture: '1' });
    expect(await Promise.all([ask(), ask()])).toEqual(
      Array(2).fill({ picture: `data:image/jpeg;base64,${JPEG}` }),
    );
    expect(count('/snapshot')).toBe(1);
  });

  it('turns the stream on once, and goes to the address the integration has', async () => {
    const { core, seen } = setup();
    const i = console_({ caCert: PEM });
    const expected = { url: `rtsps://${HOST}:7441/mediumSecret`, caCert: PEM };
    expect(await core.video('camera', {}, i)).toEqual(expected);
    expect(await core.video('camera', {}, i)).toEqual(expected);
    const writes = seen.filter((r) => r.method === 'POST');
    expect(writes.map((r) => r.body)).toEqual(['{"qualities":["medium"]}']);
  });

  it('uses a stream that is on, in the quality asked for', async () => {
    const { core, seen } = setup({ high: 'rtsps://192.168.1.1:7441/h?enableSrtp' });
    expect((await core.video('camera', { quality: 'high' }, console_())).url).toBe(
      `rtsps://${HOST}:7441/h`,
    );
    expect(seen.some((r) => r.method === 'POST')).toBe(false);
  });

  it('is only for people who signed in, unless the widget says otherwise', async () => {
    const { core } = setup();
    const i = console_();
    await expect(core.video('camera', {}, i, { signedOut: true })).rejects.toThrow('Sign in');
    expect((await core.video('camera', { signedOut: true }, i, { signedOut: true })).url).toMatch(
      /^rtsps:/,
    );
  });

  it('says why there is no video', async () => {
    const { core } = setup();
    await expect(core.video('camera', { camera: 'Garage' }, console_())).rejects.toThrow(
      'Garage is offline.',
    );
    await expect(core.widget('camera', {}, { ...console_(), type: 'unifi.cloud' })).rejects.toThrow(
      /needs a UniFi console integration/,
    );
    forgetCameras();
    await expect(setup({}, false).core.widget('camera', {}, console_())).rejects.toThrow(
      'There is no UniFi Protect there.',
    );
  });
});

describe('a recorder without UniFi Network', () => {
  it('passes the connection test', async () => {
    const { core } = setup();
    const config = { url: `https://${HOST}` };
    expect(await core.integrationTest('console', config, { apiKey: 'local-key-1234' })).toEqual({
      state: 'up',
      reason: 'UniFi Protect: 2 cameras.',
    });
  });

  it('passes with a note when it answers for UniFi Network with an error', async () => {
    const { core } = setup({}, true, 502);
    const config = { url: `https://${HOST}` };
    expect(await core.integrationTest('console', config, { apiKey: 'local-key-1234' })).toEqual({
      state: 'degraded',
      reason: 'UniFi Protect: 2 cameras. UniFi Network: UniFi answered HTTP 502.',
    });
  });

  it.each([404, 502])('lists its offline cameras in Needs attention (%i)', async (other) => {
    const { core } = setup({}, true, other);
    const i = console_();
    expect(await core.attention([i])).toEqual([
      {
        key: `${i.id}:camera:b2`,
        title: 'Camera Garage is offline',
        detail: 'UVC G4 Bullet',
        severity: 'critical',
      },
    ]);
  });
});
