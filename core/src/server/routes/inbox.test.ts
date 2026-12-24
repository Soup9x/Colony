import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InboxAddress } from '@colony/sdk';
import type { ColonyEvent } from '@colony/sdk';
import { INBOX_LIMITS } from '../../modules/inbox.js';
import { readPackage } from '../../modules/package.js';
import { createTestApp } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

const BACKEND = `
export default {
  receive: async ({ address, path, contentType, body }) => {
    if (path === 'fail') throw new Error('secret reason');
    if (path === 'nothing') return;
    if (path === 'text') return 'hi ' + body;
    return { from: address.name, path, contentType, body };
  },
  services: {
    test: {
      create: (name, { sdk }) => sdk.inbox.create(name).catch((e) => e.code),
      list: (_, { sdk }) => sdk.inbox.list(),
      remove: (id, { sdk }) => sdk.inbox.remove(id),
    },
  },
};`;

describe.runIf(TEST_DB_URL)('sdk.inbox: what other machines send to a module', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const install = async (id: string, inbox: boolean) =>
    t.deps.hub.modules.install(
      readPackage(
        makePackage(
          testManifest({ id, provides: [`${id}@1`], permissions: inbox ? { inbox } : {} }),
          { 'backend.js': BACKEND.replace('test:', `${JSON.stringify(id)}:`) },
        ),
      ),
      { source: 'upload', approve: true, actor: { actorType: 'system' } },
    );
  const call = (id: string, method: string, args: string | null = null) =>
    t.deps.hub.modules.callService(`${id}@1`, method, args, { type: 'system' }, 5000);
  const send = (
    url: string,
    token: string | null,
    payload = '{"a":1}',
    type = 'application/json',
  ) =>
    t.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': type, ...(token ? { 'x-colony-token': token } : {}) },
      payload,
    });

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    await install('box', true);
    await install('other', true);
    await install('shut', false);
  }, 60_000);
  afterAll(() => t?.close());

  it('hands a message to its module only, and answers with what that returns', async () => {
    const seen: ColonyEvent[] = [];
    const off = t.deps.hub.bus.subscribe('*', (e) => void seen.push(e));
    const box = (await call('box', 'create', 'nas')) as InboxAddress & { token: string };
    expect(box.path).toBe(`/api/v1/inbox/${box.id}`);

    const json = await send(`${box.path}/v1/logs`, box.token);
    expect(json.statusCode).toBe(200);
    expect(json.json()).toEqual({
      from: 'nas',
      path: 'v1/logs',
      contentType: 'application/json',
      body: { a: 1 },
    });
    const bearer = await t.app.inject({
      method: 'POST',
      url: `${box.path}/text`,
      headers: { authorization: `Bearer ${box.token}`, 'content-type': 'text/plain' },
      payload: 'you',
    });
    expect(bearer.body).toBe('hi you');
    expect(bearer.headers['content-type']).toMatch(/^text\/plain/);
    expect((await send(`${box.path}/nothing`, box.token)).json()).toEqual({});

    const failed = await send(`${box.path}/fail`, box.token);
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain('secret reason');
    off();
    expect(seen.map((e) => e.type)).not.toContain('webhook.received');

    const [listed] = (await call('box', 'list')) as InboxAddress[];
    expect(listed).toMatchObject({ id: box.id, name: 'nas' });
    expect(listed!.lastReceivedAt).not.toBeNull();
    expect(JSON.stringify(listed)).not.toContain(box.token);
    expect(await call('other', 'list')).toEqual([]);
  });

  it('refuses without the right token, before reading what was sent', async () => {
    const box = (await call('box', 'create', 'pc')) as InboxAddress & { token: string };
    const huge = `"${'x'.repeat(INBOX_LIMITS.bodyBytes + 10)}"`;
    expect((await send(box.path, 'wrong', huge)).statusCode).toBe(401);
    expect((await send(`${box.path}?token=${box.token}`, null)).statusCode).toBe(401);
    expect((await send('/api/v1/inbox/0123456789ab', box.token)).statusCode).toBe(401);
    expect((await send(box.path, box.token, huge)).statusCode).toBe(413);
    // Another module can't remove it; its own can.
    await call('other', 'remove', box.id);
    expect((await send(box.path, box.token)).statusCode).toBe(200);
    await call('box', 'remove', box.id);
    expect((await send(box.path, box.token)).statusCode).toBe(401);
  });

  it('needs the permission, a running module, and patience above the limit', async () => {
    expect(await call('shut', 'create', 'x')).toBe('ERR_PERMISSION');
    const box = (await call('box', 'create', 'busy')) as InboxAddress & { token: string };
    const inbox = t.deps.hub.modules.inbox;
    const checks = await Promise.all(
      Array.from({ length: INBOX_LIMITS.perMinute + 1 }, () => inbox.check(box.id, box.token)),
    );
    expect(checks.filter((c) => 'why' in c)).toEqual([{ why: 'busy' }]);
    expect((await send(box.path, box.token)).statusCode).toBe(429);

    const later = (await call('box', 'create', 'later')) as InboxAddress & { token: string };
    await t.deps.hub.modules.disable('box', { actorType: 'system' });
    expect((await send(later.path, later.token)).statusCode).toBe(503);
    await t.deps.hub.modules.uninstall('box', {
      exportData: false,
      actor: { actorType: 'system' },
    });
    expect((await send(later.path, later.token)).statusCode).toBe(401);
  });
});
