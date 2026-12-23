import { describe, expect, it } from 'vitest';
import { defineModule } from './module.ts';
import { createFakeCore } from './testing.ts';

const mod = defineModule({});

describe('fake core enforces the manifest like the real core', () => {
  it('denies secrets, devices and network without permission', async () => {
    const { sdk } = createFakeCore(mod, { manifest: { id: 'x' } });
    await expect(sdk.secrets.get('a')).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    await expect(sdk.devices.list()).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    await expect(sdk.http.fetch('https://api.example.com/')).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
    });
  });

  it("answers sdk.notify with a person's channels and refuses links out of Colony", async () => {
    const core = createFakeCore(mod, { manifest: { id: 'x' }, userChannels: { ann: 2, bob: 0 } });
    const send = (userId: string) => core.sdk.notify({ title: 'Milk', userId, link: '/m/x' });
    expect(await send('ann')).toEqual({ channels: 2 });
    expect(await send('bob')).toEqual({ channels: 0 });
    for (const link of ['https://evil.example', '//evil.example', '/\\evil.example'])
      await expect(core.sdk.notify({ title: 'x', link })).rejects.toMatchObject({
        code: 'ERR_INVALID',
      });
  });

  it('allows declared hosts, events, jobs and services only', async () => {
    const core = createFakeCore(mod, {
      manifest: {
        id: 'x',
        permissions: { network: ['*.example.com', 'nas.lan:8443'] },
        events: [{ type: 'x.happened' }, { type: 'device.deleted' }],
        jobs: [{ id: 'sync', name: 'Sync' }],
        consumes: ['other@1'],
      },
      http: (req) => ({ status: 200, body: JSON.stringify({ url: req.url }) }),
      services: (ref, method) => ({ ref, method }),
    });
    const { sdk } = core;
    expect((await sdk.http.fetch('https://api.example.com/a')).json()).toEqual({
      url: 'https://api.example.com/a',
    });
    await expect(sdk.http.fetch('https://nas.lan/')).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
    });
    await expect(sdk.http.fetch('file:///etc/passwd')).rejects.toMatchObject({
      code: 'ERR_INVALID',
    });
    await sdk.events.publish('x.happened', { n: 1 });
    await expect(sdk.events.publish('x.other')).rejects.toMatchObject({ code: 'ERR_INVALID' });
    // The core's own event types can't be published, even when declared.
    await expect(sdk.events.publish('device.deleted')).rejects.toThrow(/belongs to the core/);
    expect(await sdk.jobs.enqueue('sync')).toMatch(/^job-/);
    await expect(sdk.jobs.enqueue('nope')).rejects.toMatchObject({ code: 'ERR_INVALID' });
    expect(await sdk.services.call('other@1', 'get')).toEqual({ ref: 'other@1', method: 'get' });
    await expect(sdk.services.call('third@1', 'get')).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
    });
    await expect(sdk.status.set({ state: 'up', subject: 'module:y' })).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
    });
    await sdk.status.set({ state: 'down', subject: 'device:3' });
    expect(core.statuses).toEqual([{ state: 'down', subject: 'device:3' }]);
  });

  it('allows the addresses of tested settings, not the ones only the browser opens', async () => {
    const core = createFakeCore(
      defineModule({
        integrations: {
          server: {
            test: async (config, _secrets, { sdk }) => {
              await sdk.http.fetch(String(config.linkFirst ? config.linkUrl : config.url));
              return { state: 'up' };
            },
          },
        },
      }),
      {
        manifest: {
          id: 'x',
          permissions: { network: ['integration'] },
          integrationTypes: [
            {
              id: 'server',
              name: 'Server',
              configSchema: {
                type: 'object',
                properties: {
                  url: { type: 'string' },
                  linkUrl: { type: 'string', 'x-colony-link': true },
                },
              },
            },
          ],
        },
        http: () => ({ status: 200, body: '' }),
      },
    );
    const config = { url: 'http://nas.lan/', linkUrl: 'https://nas.example.com/' };
    expect(await core.integrationTest('server', config)).toEqual({ state: 'up' });
    await expect(
      core.integrationTest('server', { ...config, linkFirst: true }),
    ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
  });

  it('sdk.tls reaches approved hosts only: a bare host name in the settings, on any port', async () => {
    const got: string[] = [];
    const core = createFakeCore(
      defineModule({
        integrations: {
          printer: {
            async test(config, _secrets, { sdk }) {
              const c = await sdk.tls.connect(
                { host: String(config.other ?? config.host), port: 8883, serverName: 'SN1' },
                {
                  data: (d) => void got.push(new TextDecoder().decode(d)),
                  close: () => void got.push('closed'),
                },
              );
              c.write('hi');
              await new Promise((r) => setTimeout(r, 5));
              return { state: 'up' as const };
            },
          },
        },
      }),
      {
        manifest: {
          id: 'x',
          permissions: { network: ['integration'] },
          integrationTypes: [
            {
              id: 'printer',
              name: 'Printer',
              configSchema: {
                type: 'object',
                properties: { host: { type: 'string', 'x-colony-host': true } },
              },
            },
          ],
        },
        tls: (to, me) => {
          got.push(`${to.host}:${to.port} ${to.serverName}`);
          return {
            data(d) {
              me.send(d);
              me.end();
            },
          };
        },
      },
    );
    expect(await core.integrationTest('printer', { host: 'printer.lan' })).toEqual({ state: 'up' });
    expect(got).toEqual(['printer.lan:8883 SN1', 'hi', 'closed']);
    for (const config of [
      { host: 'printer.lan', other: 'nas.lan' },
      { host: 'printer.lan', other: 'x@printer.lan' },
      { host: 'printer.lan/x', other: 'printer.lan' },
    ]) {
      await expect(core.integrationTest('printer', config)).rejects.toMatchObject({
        code: 'ERR_PERMISSION',
      });
    }
  });

  it('sdk.inbox needs its permission and hands messages to receive', async () => {
    const box = defineModule({
      receive: ({ address, path, body }) => (path ? `${address.name} ${path}` : { body }),
    });
    await expect(createFakeCore(box).sdk.inbox.create('nas')).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
    });
    const core = createFakeCore(box, { manifest: { permissions: { inbox: true } } });
    const { id, token } = await core.sdk.inbox.create('nas');
    expect(token).toBeTruthy();
    expect(await core.receive(id, { a: 1 })).toEqual({ body: { a: 1 } });
    expect(await core.receive(id, 'x', 'v1/logs')).toBe('nas v1/logs');
    expect((await core.sdk.inbox.list())[0]).not.toHaveProperty('token');
    await core.sdk.inbox.remove(id);
    await expect(core.receive(id, null)).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
  });

  it('kv honours TTLs on the injected clock', async () => {
    let now = 1_000_000;
    const { sdk } = createFakeCore(mod, { now: () => now });
    await sdk.kv.set('a', 1, { ttlSec: 10 });
    await sdk.kv.set('b', 2);
    expect(await sdk.kv.list()).toEqual([
      { key: 'a', value: 1 },
      { key: 'b', value: 2 },
    ]);
    now += 10_000;
    expect(await sdk.kv.get('a')).toBeUndefined();
    expect(await sdk.kv.list()).toEqual([{ key: 'b', value: 2 }]);
  });
});
