import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchActivity } from '../activity/activity.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { secrets, users } from '../db/schema/index.js';
import { SecretBox } from '../secrets/secretBox.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { AlertService } from './alerts.js';
import { ChannelError, type Message } from './channels.js';
import { DeviceService } from './devices.js';
import { EventBus } from './events.js';
import { NotifyService, type Senders } from './notify.js';
import { StatusService } from './status.js';

const system = { actorType: 'system' as const };
const flush = () => new Promise((r) => setTimeout(r, 5));
const DISCORD = 'https://discord.com/api/webhooks/123/abc-DEF_1';

describe.runIf(TEST_DB_URL)('notifications and alerts (integration)', () => {
  let drop: () => Promise<void>;
  let close: () => Promise<void>;
  let db: ReturnType<typeof createDb>['db'];
  let bus: EventBus;
  let status: StatusService;
  let devices: DeviceService;
  let notify: NotifyService;
  let alerts: AlertService;
  let now = Date.now();
  const sent: { channel: string; m: Message }[] = [];
  let failNext: ChannelError | null = null;
  const senders: Senders = {
    discord: async (url, m) => {
      if (failNext) {
        const e = failNext;
        failNext = null;
        throw e;
      }
      sent.push({ channel: url, m });
    },
    teams: async (url, m) => void sent.push({ channel: url, m }),
    slack: async (url, m) => void sent.push({ channel: url, m }),
    ntfy: async (c, _t, m) => void sent.push({ channel: `ntfy:${c.topic}`, m }),
    email: async (c, _p, m) => void sent.push({ channel: `mail:${c.to.join(',')}`, m }),
  };
  let nas = 0;
  let sw = 0;
  let behind = 0;

  beforeAll(async () => {
    const t = await createTestDatabase();
    drop = t.drop;
    const dataDir = await mkdtemp(join(tmpdir(), 'colony-alerts-'));
    await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
    const c = createDb(t.url);
    db = c.db;
    close = () => c.pool.end();
    bus = new EventBus(() => []);
    status = new StatusService(db, bus);
    devices = new DeviceService(db, bus, () => []);
    notify = new NotifyService(db, {
      secretBox: new SecretBox(randomBytes(32)),
      senders,
      address: async () => 'https://colony.example.com',
      now: () => now,
    });
    alerts = new AlertService(db, bus, status, notify, () => now);
    await alerts.start();
    nas = (await devices.create({ name: 'nas', tags: ['storage'] }, system)).id;
    sw = (await devices.create({ name: 'switch' }, system)).id;
    behind = (await devices.create({ name: 'pi', parentId: sw }, system)).id;
  }, 60_000);
  afterAll(async () => {
    alerts?.stop();
    notify?.stop();
    await close?.();
    await drop?.();
  });
  beforeEach(async () => {
    await notify.flush();
    sent.length = 0;
    now += 3_600_000; // past every cooldown
  });

  it('keeps channel secrets sealed and write-only, and checks them', async () => {
    await expect(
      notify.createChannel(
        {
          name: 'Bad',
          type: 'discord',
          config: {},
          secrets: { url: 'https://example.com/api/webhooks/1/x' },
          minSeverity: 'info',
          enabled: true,
        },
        system,
      ),
    ).rejects.toThrow(/webhook URL Discord shows/);
    await expect(
      notify.createChannel(
        {
          name: 'Mail',
          type: 'email',
          config: {
            host: 'mail.local',
            port: 25,
            security: 'none',
            username: 'me',
            from: 'a@example.com',
            to: ['x@example.com'],
          },
          secrets: { password: 'pw' },
          minSeverity: 'info',
          enabled: true,
        },
        system,
      ),
    ).rejects.toThrow(/clear text/);
    const c = await notify.createChannel(
      {
        name: 'Discord',
        type: 'discord',
        config: {},
        secrets: { url: DISCORD },
        minSeverity: 'info',
        enabled: true,
      },
      system,
    );
    expect(c.secrets).toEqual({ url: true });
    expect(JSON.stringify(c)).not.toContain('abc-DEF');
    const [row] = await db
      .select()
      .from(secrets)
      .where(sql`owner = ${`channel:${c.id}`}`);
    expect(row!.value).not.toContain('abc-DEF');
    // Changing other fields keeps the secret.
    expect((await notify.updateChannel(c.id, { name: 'Discord!' }, system)).secrets).toEqual({
      url: true,
    });
    expect(await notify.testChannel(c.id, system)).toEqual({ ok: true });
    expect(sent.at(-1)?.channel).toBe(DISCORD);
    await notify.updateChannel(c.id, { name: 'Discord' }, system);
  });

  it('delivers by severity and records failures', async () => {
    const mail = await notify.createChannel(
      {
        name: 'Mail',
        type: 'email',
        config: {
          host: 'mail.local',
          port: 587,
          security: 'starttls',
          from: 'colony@example.com',
          to: ['me@example.com'],
        },
        secrets: {},
        minSeverity: 'critical',
        enabled: true,
      },
      system,
    );
    expect(await notify.send('module:x', { title: 'FYI', severity: 'info' })).toMatchObject({
      result: 'sent',
    });
    expect(await notify.send('module:x', { title: 'Fire', severity: 'critical' })).toMatchObject({
      result: 'sent',
    });
    await notify.flush();
    expect(sent.map((s) => `${s.channel} ${s.m.title}`)).toEqual([
      `${DISCORD} FYI`,
      `${DISCORD} Fire`,
      'mail:me@example.com Fire',
    ]);
    // Only the channels asked for.
    sent.length = 0;
    await notify.send(
      'module:x',
      { title: 'Mail only', severity: 'critical' },
      { channelIds: [mail.id] },
    );
    await notify.flush();
    expect(sent.map((s) => s.channel)).toEqual(['mail:me@example.com']);

    failNext = new ChannelError("Discord doesn't know this webhook.", false);
    await notify.send('module:x', { title: 'Lost', severity: 'warning' });
    await notify.flush();
    const discord = (await notify.listChannels()).find((c) => c.type === 'discord')!;
    expect(discord.lastError).toMatch(/doesn't know/);
    const failed = await searchActivity(db, { action: 'notification.failed' });
    expect(failed.items[0]?.details).toMatchObject({ channel: 'Discord', title: 'Lost' });
    await notify.deleteChannel(mail.id, system);
  });

  it("sends a person's reminders only to their channels, and keeps the text private", async () => {
    const [ann, bob] = await db
      .insert(users)
      .values([
        { username: 'ann', passwordHash: 'x', role: 'viewer' },
        { username: 'bob', passwordHash: 'x', role: 'viewer' },
      ])
      .returning({ id: users.id });
    const ntfy = {
      type: 'ntfy' as const,
      config: { server: 'https://ntfy.sh', topic: 'ann-phone' },
      secrets: {},
      enabled: true,
    };
    await expect(
      notify.createChannel(
        { ...ntfy, name: 'Nobody', minSeverity: 'info', userId: crypto.randomUUID() },
        system,
      ),
    ).rejects.toThrow(/no account/);
    const c = await notify.createChannel(
      { ...ntfy, name: 'Phone', minSeverity: 'critical', alerts: false, userId: ann!.id },
      system,
    );
    expect(c).toMatchObject({ alerts: false, userId: ann!.id, secrets: { token: false } });

    // Alerts skip it, reminders reach it: below its minimum severity and during maintenance.
    await notify.send('core', { title: 'Down', severity: 'critical' });
    await notify.flush();
    expect(sent.map((x) => x.channel)).not.toContain('ntfy:ann-phone');
    sent.length = 0;
    const w = await notify.createWindow(
      {
        name: 'All',
        startsAt: new Date(now - 1000).toISOString(),
        endsAt: new Date(now + 60_000).toISOString(),
        deviceIds: [],
      },
      system,
    );
    const reminder = { title: 'Call the dentist', body: 'secret', link: '/m/planner?item=1' };
    expect(await notify.send('module:planner', { ...reminder, userId: ann!.id })).toEqual({
      result: 'sent',
      channels: 1,
    });
    // The same reminder for someone else isn't a duplicate; bob has no channel.
    expect(await notify.send('module:planner', { ...reminder, userId: bob!.id })).toEqual({
      result: 'sent',
      channels: 0,
    });
    expect(await notify.send('module:planner', { ...reminder, userId: ann!.id })).toEqual({
      result: 'deduplicated',
      channels: 1,
    });
    await notify.flush();
    expect(sent).toEqual([
      {
        channel: 'ntfy:ann-phone',
        m: {
          title: 'Call the dentist',
          body: 'secret',
          severity: 'info',
          link: 'https://colony.example.com/m/planner?item=1',
        },
      },
    ]);
    const log = await searchActivity(db, { actorId: 'module:planner' });
    expect(log.items).toHaveLength(2);
    expect(JSON.stringify(log.items)).not.toMatch(/dentist|secret/);

    // A link can't lead away from Colony.
    sent.length = 0;
    await notify.send('module:planner', { title: 'x', link: '/\\evil.example', userId: ann!.id });
    await notify.flush();
    expect(sent[0]!.m).not.toHaveProperty('link');

    // Deleting the person leaves a channel that gets nothing of theirs.
    await db.delete(users).where(eq(users.id, ann!.id));
    expect(await notify.getChannel(c.id)).toMatchObject({ userId: null });
    await notify.deleteWindow(w.id, system);
    await notify.deleteChannel(c.id, system);
  });

  it('holds notifications back during maintenance, for the device and those behind it', async () => {
    const w = await notify.createWindow(
      {
        name: 'Switch firmware',
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3_600_000).toISOString(),
        deviceIds: [sw],
      },
      system,
    );
    expect(w.active).toBe(true);
    expect(await notify.send('module:x', { title: 'a', subject: `device:${sw}` })).toMatchObject({
      result: 'suppressed',
    });
    expect(
      await notify.send('module:x', { title: 'b', subject: `device:${behind}` }),
    ).toMatchObject({ result: 'suppressed' });
    expect(await notify.send('module:x', { title: 'c', subject: `device:${nas}` })).toMatchObject({
      result: 'sent',
    });
    expect(await notify.send('module:x', { title: 'd' })).toMatchObject({ result: 'sent' });
    await expect(
      notify.createWindow(
        { name: 'x', startsAt: w.startsAt, endsAt: w.endsAt, deviceIds: [9999] },
        system,
      ),
    ).rejects.toThrow(/Unknown devices: 9999/);
    await notify.deleteWindow(w.id, system);
    expect(await notify.send('module:x', { title: 'a2', subject: `device:${sw}` })).toMatchObject({
      result: 'sent',
    });
  });

  async function sample(deviceId: number, value: number) {
    await db.execute(sql`INSERT INTO metrics.samples (time, device_id, module_id, key, value)
      VALUES (${new Date(now).toISOString()}::timestamptz, ${deviceId}, 'system', 'cpu.percent', ${value})`);
  }

  it('fires a metric rule after its duration and sends a recovery notice', async () => {
    const rule = await alerts.create(
      {
        name: 'Hot CPU',
        enabled: true,
        kind: 'metric',
        condition: { key: 'cpu.percent', op: 'above', threshold: 90, forMin: 5 },
        scope: { kind: 'tag', tag: 'storage' },
        severity: 'critical',
        channelIds: [],
      },
      system,
    );
    await sample(nas, 95);
    await sample(sw, 99); // not tagged: out of scope
    await alerts.evaluate();
    expect((await alerts.current()).map((a) => [a.subjectName, a.state])).toEqual([
      ['nas', 'pending'],
    ]);
    now += 6 * 60_000;
    await sample(nas, 97.25);
    await alerts.evaluate();
    await notify.flush();
    expect((await alerts.current())[0]).toMatchObject({ state: 'firing', notified: true });
    expect(sent.map((s) => s.m.title)).toEqual(['nas: cpu.percent is 97.3']);
    expect(sent[0]!.m.severity).toBe('critical');

    // Still hot: nothing new.
    now += 60_000;
    await sample(nas, 96);
    await alerts.evaluate();
    await notify.flush();
    expect(sent).toHaveLength(1);

    now += 60_000;
    await sample(nas, 20);
    await alerts.evaluate();
    await notify.flush();
    expect(await alerts.current()).toEqual([]);
    expect(sent.at(-1)?.m).toMatchObject({
      title: 'Resolved: nas cpu.percent is back to 20',
      recovery: true,
    });
    const log = await searchActivity(db, { action: 'alert.resolved' });
    expect(log.items[0]?.details).toMatchObject({ rule: 'Hot CPU', notified: true });
    await alerts.delete(rule.id, system);
  });

  it('holds a status alert back when a parent device is down, and sends no recovery', async () => {
    const rule = await alerts.create(
      {
        name: 'Down',
        enabled: true,
        kind: 'status',
        condition: { state: 'down', forMin: 0 },
        scope: { kind: 'all' },
        severity: 'warning',
        channelIds: [],
      },
      system,
    );
    await status.set({
      subject: `device:${sw}`,
      source: 'module:ping',
      state: 'down',
      reason: 'No reply',
    });
    await status.set({ subject: `device:${behind}`, source: 'module:ping', state: 'down' });
    await status.set({ subject: `device:${nas}`, source: 'module:ping', state: 'up' });
    await alerts.evaluate();
    await notify.flush();
    expect(sent.map((s) => s.m.title)).toEqual(['switch is down']);
    const cur = await alerts.current();
    expect(cur.find((a) => a.subjectName === 'pi')).toMatchObject({
      state: 'firing',
      notified: false,
      reason: 'Held back: switch is down.',
    });

    now += 60_000;
    await status.set({ subject: `device:${sw}`, source: 'module:ping', state: 'up' });
    await status.set({ subject: `device:${behind}`, source: 'module:ping', state: 'up' });
    await alerts.evaluate();
    await notify.flush();
    expect(sent.map((s) => s.m.title)).toEqual(['switch is down', 'Resolved: switch is up again']);
    await alerts.delete(rule.id, system);
  });

  it('notifies on matching events in scope', async () => {
    await expect(
      alerts.create(
        {
          name: 'Samples',
          enabled: true,
          kind: 'event',
          condition: { type: 'agent.sample', match: {} },
          scope: { kind: 'all' },
          severity: 'info',
          channelIds: [],
        },
        system,
      ),
    ).rejects.toThrow(/too often/);
    const rule = await alerts.create(
      {
        name: 'Device removed',
        enabled: true,
        kind: 'event',
        condition: { type: 'device.*', match: { name: 'gone' } },
        scope: { kind: 'all' },
        severity: 'warning',
        channelIds: [],
      },
      system,
    );
    bus.publish({
      type: 'device.created',
      source: 'core',
      subject: 'device:77',
      payload: { name: 'other' },
    });
    bus.publish({
      type: 'device.deleted',
      source: 'core',
      subject: 'device:77',
      payload: { name: 'gone' },
    });
    // The rule reads the database before it sends, so wait for the message, not for a time.
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 5000 });
    await notify.flush();
    expect(sent.map((s) => s.m.title)).toEqual(['Device removed: device.deleted (device:77)']);
    await alerts.update(rule.id, { ...rule, enabled: false }, system);
    bus.publish({
      type: 'device.deleted',
      source: 'core',
      subject: 'device:78',
      payload: { name: 'gone' },
    });
    await flush();
    await notify.flush();
    expect(sent).toHaveLength(1);
  });
});
