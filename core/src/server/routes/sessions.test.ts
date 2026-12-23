import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../auth/passwords.js';
import { sessions, users } from '../../db/schema/index.js';
import { DEFAULT_SETTINGS } from '../../settings/settings.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';
const MIN = 60_000;

describe.runIf(TEST_DB_URL)('sessions and the sign-in log (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
    await t.deps.db.insert(users).values({
      username: 'guest',
      passwordHash: await hashPassword(PASSWORD),
      role: 'viewer',
    });
  }, 60_000);
  afterAll(async () => t?.close());
  beforeEach(async () => {
    const { sessionIdleMinutes, sessionMaxHours, trustedProxies } = DEFAULT_SETTINGS;
    await t.deps.settings.update({ sessionIdleMinutes, sessionMaxHours, trustedProxies });
  });

  const signIn = async (username = 'admin', headers: Record<string, string> = {}) => {
    const c = new TestClient(t.app);
    const r = await c.post('/api/v1/auth/login', { username, password: PASSWORD }, headers);
    expect(r.status).toBe(200);
    return c;
  };
  /** Make the session `c` just started look older. */
  const age = async (c: TestClient, set: { seen?: number; created?: number }) => {
    const own = (await c.get('/api/v1/auth/sessions')).body.items.find(
      (s: { current: boolean }) => s.current,
    );
    const at = (min?: number) => (min === undefined ? undefined : new Date(Date.now() - min * MIN));
    const [row] = await t.deps.db
      .update(sessions)
      .set({
        ...(set.seen === undefined ? {} : { lastSeenAt: at(set.seen)! }),
        ...(set.created === undefined ? {} : { createdAt: at(set.created)! }),
      })
      .where(eq(sessions.createdAt, new Date(own.createdAt)))
      .returning();
    expect(row).toBeDefined();
  };
  const status = async (c: TestClient) => (await c.get('/api/v1/auth/me')).status;

  it('ends a session nobody used, also when the limit was set after signing in', async () => {
    const c = await signIn();
    await age(c, { seen: 31 });
    expect(await status(c)).toBe(200);
    await t.deps.settings.update({ sessionIdleMinutes: 30 });
    expect(await status(c)).toBe(401);
  });

  it('only use keeps a session alive, not pages that refresh themselves', async () => {
    await t.deps.settings.update({ sessionIdleMinutes: 30 });
    const c = await signIn();
    await age(c, { seen: 20 });
    const before = (await c.get('/api/v1/auth/me')).body.timeout;
    expect(before.idleSec).toBe(1800);
    expect(before.endsInSec).toBeLessThanOrEqual(600);
    await c.get('/api/v1/boards');
    expect((await c.get('/api/v1/auth/me')).body.timeout.endsInSec).toBeLessThanOrEqual(600);
    const r = await c.post('/api/v1/auth/active');
    expect(r.body.timeout.endsInSec).toBeGreaterThan(1790);
    expect(String(r.headers['set-cookie'])).toMatch(/Max-Age=(1800|1799)/);
  });

  it('ends a session at the longest time, however much it is used', async () => {
    await t.deps.settings.update({ sessionMaxHours: 12 });
    const c = await signIn();
    await age(c, { created: 11 * 60 + 50 });
    const r = await c.post('/api/v1/auth/active');
    expect(r.body.timeout.maxEndsInSec).toBeLessThanOrEqual(600);
    expect(r.body.timeout.endsInSec).toBeLessThanOrEqual(600);
    await age(c, { created: 12 * 60 + 1 });
    expect(await status(c)).toBe(401);
  });

  it('a public board stays open in a browser whose session timed out', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    await admin.patch(`/api/v1/boards/${home.id}`, { public: true });
    const c = await signIn();
    await t.deps.settings.update({ sessionIdleMinutes: 5 });
    await age(c, { seen: 6 });
    expect(await status(c)).toBe(401);
    expect((await c.get('/api/v1/kiosk/home')).status).toBe(200);
    const ws = await t.app.injectWS('/api/v1/live', {
      headers: { host: 'colony.test', origin: 'http://colony.test', cookie: c.cookie },
    });
    expect(ws.readyState).toBe(1);
    ws.terminate();
    await admin.patch(`/api/v1/boards/${home.id}`, { public: false });
  });

  it('lists and ends sessions: your own, and for admins anyone’s', async () => {
    const guest = await signIn('guest', { 'user-agent': 'Guest/1' });
    const other = await signIn('guest');
    const mine = (await guest.get('/api/v1/auth/sessions')).body.items;
    expect(mine).toHaveLength(2);
    expect(mine.filter((s: { current: boolean }) => s.current)).toEqual([
      expect.objectContaining({ username: 'guest', userAgent: 'Guest/1', pending: false }),
    ]);
    expect((await guest.get('/api/v1/auth/sessions?all=1')).status).toBe(403);
    expect((await guest.get('/api/v1/auth/sign-ins')).status).toBe(403);

    const all = (await admin.get('/api/v1/auth/sessions?all=1')).body.items as {
      id: string;
      username: string;
    }[];
    const admins = all.find((s) => s.username === 'admin')!;
    // A viewer can't end an admin's session, nor learn that it exists.
    expect((await guest.req('DELETE', `/api/v1/auth/sessions/${admins.id}`)).status).toBe(404);
    expect((await guest.post('/api/v1/auth/sessions/end-others')).body).toEqual({ ended: 1 });
    expect(await status(other)).toBe(401);
    const id = mine.find((s: { current: boolean }) => s.current).id;
    expect((await admin.req('DELETE', `/api/v1/auth/sessions/${id}`)).status).toBe(204);
    expect(await status(guest)).toBe(401);
  });

  it('logs sign-ins, refusals, lockouts and sign-outs with address and browser', async () => {
    const via = { 'x-forwarded-for': '203.0.113.9', 'user-agent': 'Firefox/140' };
    const log = async (q = '') =>
      (await admin.get(`/api/v1/auth/sign-ins${q}`)).body as {
        items: Record<string, unknown>[];
        next: number | null;
      };

    const c = await signIn('guest', via);
    // The proxy isn't trusted yet: its header is ignored.
    expect((await log()).items[0]).toMatchObject({
      kind: 'sign_in',
      result: 'ok',
      username: 'guest',
      method: 'password',
      userAgent: 'Firefox/140',
      ip: '127.0.0.1',
    });
    expect((await c.patch('/api/v1/settings', { trustedProxies: ['127.0.0.1'] })).status).toBe(403);
    expect(
      (await admin.patch('/api/v1/settings', { trustedProxies: ['127.0.0.1'] })).body
        .trustedProxies,
    ).toEqual(['127.0.0.1']);
    expect((await admin.patch('/api/v1/settings', { trustedProxies: ['lan'] })).status).toBe(400);
    expect((await c.get('/api/v1/settings')).body).not.toHaveProperty('trustedProxies');

    await c.post('/api/v1/auth/logout', {}, via);
    const bad = new TestClient(t.app);
    for (let i = 0; i < 5; i++)
      await bad.post('/api/v1/auth/login', { username: 'nobody', password: 'x' }, via);

    const denied = await log('?result=denied&q=203.0.113.9');
    expect(denied.items).toHaveLength(5);
    expect(denied.items[0]).toMatchObject({ username: 'nobody', lockedForSec: 60 });
    expect(denied.items[1]).toMatchObject({ lockedForSec: null });
    const page = await log('?limit=6&q=firefox');
    expect(page.items[5]).toMatchObject({ kind: 'sign_out', ip: '203.0.113.9' });
    expect(page.next).not.toBeNull();
    expect((await log(`?q=firefox&before=${page.next}`)).items).toHaveLength(1);
    expect((await log('?q=%25')).items).toHaveLength(0);
  });
});
