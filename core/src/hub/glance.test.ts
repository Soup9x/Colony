import type { Manifest } from '@colony/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPackage } from '../modules/package.js';
import { createTestApp } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';
import { makePackage, testManifest } from '../test/packages.js';
import { driveOf, homeOf, nextUp } from './glance.js';

const NOW = Date.parse('2026-12-23T17:00:00Z');
const H = 3_600_000;
const iso = (h: number) => new Date(NOW + h * H).toISOString();
const event = (title: string, from: number, to: number, over: object = {}) => ({
  kind: 'event',
  title,
  day: '2026-12-23',
  time: '12:00',
  start: NOW + from * H,
  end: NOW + to * H,
  done: false,
  ...over,
});
const task = (title: string, due: number | null, over: object = {}) => ({
  title,
  day: '2026-12-23',
  time: '12:00',
  due: due === null ? null : NOW + due * H,
  done: false,
  ...over,
});
const day = (over: object = {}) => ({
  today: '2026-12-23',
  events: [],
  tomorrow: [],
  tasks: [],
  ...over,
});

describe("what's next", () => {
  const allDay = event('Holiday', -17, 7, { time: null });
  const next = (over: object) => nextUp(day(over), NOW);

  it('is the nearest thing with a time today, an event or a to-do', () => {
    const events = [event('Over', -3, -2), allDay, event('Dinner', 3, 4), event('Call', 2, 3)];
    expect(next({ events })).toEqual({
      kind: 'event',
      title: 'Call',
      day: '2026-12-23',
      start: iso(2),
      when: 'today',
    });
    expect(next({ events, tasks: [task('Bins', 1)] })).toMatchObject({
      kind: 'task',
      title: 'Bins',
      start: iso(1),
    });
  });

  it('then what is on now, what is late, what has only a day, and tomorrow', () => {
    const on = event('Meeting', -1, 1);
    const late = task('Pay rent', -5);
    const tomorrow = [
      event('Trip', 7, 31, { time: null, day: '2026-12-24' }),
      event('Dentist', 16, 17, { day: '2026-12-24' }),
    ];
    const all = { events: [allDay, on], tasks: [late], tomorrow };
    expect(next(all)).toMatchObject({ title: 'Meeting', when: 'now' });
    expect(next({ ...all, events: [allDay] })).toMatchObject({
      title: 'Pay rent',
      when: 'overdue',
    });
    const someday = task('Water plants', 7, { time: null });
    expect(next({ events: [allDay], tasks: [someday], tomorrow })).toMatchObject({
      title: 'Water plants',
      start: null,
      when: 'today',
    });
    expect(next({ events: [allDay], tomorrow })).toMatchObject({ title: 'Holiday', start: null });
    expect(next({ tomorrow })).toMatchObject({ title: 'Dentist', when: 'tomorrow' });
    expect(next({})).toBeNull();
  });

  it('leaves out what is done and counts a to-do once', () => {
    const events = [event('Bins', 1, 1, { kind: 'task' })];
    expect(next({ events, tasks: [task('Bins', 1, { done: true })] })).toBeNull();
  });

  it('refuses an answer it does not understand', () => {
    expect(() => nextUp({ events: 'x' }, NOW)).toThrow();
  });
});

it('shows a drive time only while it is fresh', () => {
  const drive = { to: 'Work', minutes: 23.6, at: iso(-0.1) };
  expect(driveOf(drive, NOW)).toEqual({ ...drive, minutes: 24, usualMinutes: null });
  expect(driveOf({ ...drive, at: iso(-1) }, NOW)).toBeNull();
  expect(driveOf(null, NOW)).toBeNull();
});

it('puts a weather warning before anything else, but not a watch', () => {
  const item = (key: string, severity: 'critical' | 'warning') => ({
    key,
    severity,
    title: key,
    source: 'x',
  });
  const top = (...items: ReturnType<typeof item>[]) =>
    homeOf({ items, more: 0, unchecked: [] }).title;
  const nas = item('status:agent:nas', 'critical');
  expect(top(nas, item('severe-weather:1', 'critical'))).toBe('severe-weather:1');
  const storm = { ...item('severe-weather:1', 'critical'), title: 'Tornado Warning until 6:45 PM' };
  expect(homeOf({ items: [storm], more: 0, unchecked: [] })).toMatchObject({
    title: 'Tornado Warning',
    detail: 'until 6:45 PM',
  });
  expect(top(nas, item('severe-weather:1', 'warning'))).toBe('status:agent:nas');
});

/** A calendar that knows who asks, and a commute that breaks. */
const PLANNER = `export default { services: { 'planner-day': { today: (_a, { actor }) => ({
  today: '2026-12-23', tomorrow: [], tasks: [],
  events: [{ kind: 'event', title: actor.type + ' ' + actor.id, day: '2026-12-23', time: '12:00',
    start: Date.now() + 3600000, end: Date.now() + 7200000, done: false }] }) } } };`;
const COMMUTE = `export default { services: { commute: { current() { throw new Error('no'); } } } };`;
const BROKEN = `export default { attention: () => [
  { key: 'a', title: 'Small thing' }, { key: 'b', title: 'NAS offline', severity: 'critical' }] };`;

describe.runIf(TEST_DB_URL)('the glance over real modules', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const actor = { actorType: 'system', actorId: null } as const;
  const install = async (over: Partial<Manifest>, backend: string) => {
    const files = { 'backend.js': backend, 'frontend.js': '' };
    const pkg = readPackage(makePackage(testManifest(over), files));
    await t.deps.hub.modules.install(pkg, { source: 'upload', approve: true, actor });
  };
  const glance = () => t.deps.hub.glance.forUser({ type: 'user', id: 'u1' });

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
  }, 60_000);
  afterAll(() => t?.close());

  it('has every part it can get, as the person who asks', async () => {
    expect(await glance()).toMatchObject({ next: null, drive: null });
    await install({ id: 'cal', name: 'Cal', provides: ['planner-day@1'] }, PLANNER);
    await install({ id: 'com', name: 'Com', provides: ['commute@1'] }, COMMUTE);
    await install({ id: 'broken', name: 'Broken' }, BROKEN);
    (t.deps.hub.attention as unknown as { shared: null }).shared = null;
    expect(await glance()).toMatchObject({
      home: { state: 'critical', title: 'NAS offline', problems: 2, unchecked: [] },
      next: { title: 'user u1' },
      drive: null,
    });
  });
});
