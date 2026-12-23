import {
  defineModule,
  type Actor,
  type HandlerContext,
  type Json,
  type Sdk,
  type ViewContext,
  type WidgetContext,
} from '@colony/sdk';
import { parseQuick, type Quick } from './quick.ts';
import { dismiss, dueFor, prune, tick, type Due } from './remind.ts';
import { describeRule } from './repeat.ts';
import {
  create,
  draftOf,
  entries,
  find,
  iso,
  LIMITS,
  notes,
  plan,
  PlannerError,
  prefsOf,
  remove,
  search,
  setDone,
  sortEntries,
  tasks,
  update,
  zoneOf,
  type Draft,
  type Entry,
  type Item,
  type Note,
  type Person,
  type Prefs,
  type Task,
} from './store.ts';
import { Sync, type GCalendar } from './sync.ts';
import { addDays, dayNumber, isDay, isTime, wallOf } from './time.ts';

/**
 * Calendar, to-dos and notes. Everything belongs to the person who made it: every query has
 * their id in it, taken from Colony (`ctx.actor`) and never from the browser. What a widget
 * gets by itself (which visitors of a public board see too) is only a counter that says when
 * to ask again.
 */

export interface Signal {
  /** Changes with every change to anyone's items. */
  rev: string;
}

export interface Home {
  me: string;
  admin: boolean;
  zone: string;
  today: string;
  now: number;
  tasks: Task[];
  notes: Note[];
  due: Due[];
  /** The last reminder reached no phone or chat: no channel is set up for this person. */
  silent: boolean;
  /** When this person is reminded of things without a time. */
  morning: string;
  google: { state: 'off' | 'on' | 'expired'; problem: string | null };
}

export interface Range {
  entries: Entry[];
  problem: string | null;
}

export interface FullItem extends Draft {
  id: string;
  mine: boolean;
  by: string;
  done: boolean;
  /** How it repeats, in words. */
  repeats: string;
  updatedAt: string;
}

export interface Settings {
  prefs: Prefs;
  google: {
    ready: boolean;
    state: 'off' | 'on' | 'expired';
    email: string | null;
    problem: string | null;
    syncedAt: string | null;
    popups: boolean;
    shown: string[];
    calendars: GCalendar[];
  };
  /** Admins only. */
  clientId?: string;
}

let rev = 0;
const started = Date.now().toString(36);
const changed = () => void rev++;
let sync = new Sync(changed);

const signal = (sdk: Sdk): Signal => ({
  rev: `${started}.${rev}.${wallOf(Date.now(), zoneOf(sdk)).day}`,
});

function person(actor: Actor | undefined): Person {
  if (!actor?.id) throw new PlannerError('Sign in to see your calendar.');
  return { id: actor.id, name: actor.name ?? '' };
}

const googleState = (a: { expired: boolean; problem: string | null } | null) =>
  !a || a.problem === 'disconnected' ? 'off' : a.expired ? 'expired' : 'on';

async function home(sdk: Sdk, actor: Actor | undefined): Promise<Home> {
  const user = person(actor).id;
  const now = Date.now();
  const zone = zoneOf(sdk);
  const [t, n, due, account, prefs, last] = await Promise.all([
    tasks(sdk, user, now),
    notes(sdk, user),
    dueFor(sdk, user, now),
    sync.account(sdk, user),
    prefsOf(sdk, user),
    sdk.db.query<{ channels: number }>(
      'SELECT channels FROM alerts WHERE owner = $1 AND sent_at IS NOT NULL ORDER BY id DESC LIMIT 1',
      [user],
    ),
  ]);
  const state = googleState(account);
  return {
    me: user,
    admin: actor?.role === 'admin',
    zone,
    today: wallOf(now, zone).day,
    now,
    tasks: t,
    notes: n,
    due,
    silent: last.rows[0]?.channels === 0,
    morning: prefs.morning,
    google: { state, problem: state === 'on' ? account!.problem : null },
  };
}

async function range(sdk: Sdk, user: string, from?: string, to?: string): Promise<Range> {
  if (!isDay(from) || !isDay(to) || to < from) throw new PlannerError('Which days?');
  if (dayNumber(to) - dayNumber(from) > LIMITS.rangeDays)
    throw new PlannerError(`At most ${LIMITS.rangeDays} days at a time.`);
  const [mine, others] = await Promise.all([
    entries(sdk, user, from, to),
    sync.others(sdk, user, from, to),
  ]);
  return { entries: sortEntries([...mine, ...others.entries]), problem: others.problem };
}

function full(item: Item, user: string): FullItem {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    body: item.body,
    day: item.day,
    time: item.at,
    minutes: item.minutes,
    days: item.days,
    rrule: item.rrule,
    remind: item.remind,
    color: item.color,
    pinned: item.pinned,
    shared: item.shared,
    mine: item.owner === user,
    by: item.owner_name,
    done: !!item.done_at,
    repeats: describeRule(item.rrule),
    updatedAt: iso(item.updated_at),
  };
}

async function settings(sdk: Sdk, actor: Actor | undefined): Promise<Settings> {
  const user = person(actor).id;
  const [prefs, account, app] = await Promise.all([
    prefsOf(sdk, user),
    sync.account(sdk, user),
    sync.google.app(sdk),
  ]);
  const state = googleState(account);
  let calendars: GCalendar[] = [];
  let problem = state === 'on' ? account!.problem : null;
  if (state === 'on')
    calendars = await sync.calendars(sdk, account!).catch((err: Error) => {
      problem ??= err.message;
      return [];
    });
  return {
    prefs,
    google: {
      ready: !!app,
      state,
      email: state === 'off' ? null : account!.email,
      problem,
      syncedAt: account?.synced_at ? iso(account.synced_at) : null,
      popups: account?.popups ?? true,
      shown: account?.shown ?? [],
      calendars,
    },
    ...(actor?.role === 'admin' ? { clientId: app?.clientId ?? '' } : {}),
  };
}

/** What an element asks for with `context.load`. */
async function answer({ sdk, params, actor }: ViewContext | WidgetContext) {
  switch (params.view) {
    case undefined:
      return signal(sdk);
    case 'home':
      return home(sdk, actor);
    case 'range':
      return range(sdk, person(actor).id, params.from, params.to);
    case 'item': {
      const user = person(actor).id;
      return full(await find(sdk, user, params.id ?? ''), user);
    }
    case 'settings':
      return settings(sdk, actor);
    default:
      throw new PlannerError('Unknown view.');
  }
}

/** What the `planner-day@1` service answers: one person's day. */
export interface Day {
  today: string;
  /** Today's, and if there are any, tomorrow's. To-dos are in `tasks`. */
  events: Entry[];
  tomorrow: Entry[];
  /** To do today or overdue. */
  tasks: Task[];
  doneToday: number;
  /** Why some of it may be missing (Google). */
  problem: string | null;
}

/**
 * Whose day it is. Colony itself may ask as the person who is signed in. For a module it only
 * says which one calls, not for whom, so only the Morning brief gets an answer: it passes on the
 * user id Colony gave it. Any other module could name anyone.
 */
const TRUSTED = ['module:brief'];

function whose(args: Json, caller: Actor | undefined): string {
  if (caller?.type === 'user' && caller.id) return caller.id;
  if (caller?.type !== 'system' || !TRUSTED.includes(caller.id ?? ''))
    throw new PlannerError("This module can't ask for people's calendars.");
  const user = (args as { user?: Json } | null)?.user;
  if (typeof user !== 'string' || !user) throw new PlannerError('Whose day?');
  return user;
}

async function day(sdk: Sdk, user: string): Promise<Day> {
  const now = Date.now();
  const zone = zoneOf(sdk);
  const today = wallOf(now, zone).day;
  const next = addDays(today, 1);
  const [{ entries: all, problem }, list, account] = await Promise.all([
    range(sdk, user, today, next),
    tasks(sdk, user, now),
    sync.account(sdk, user),
  ]);
  const events = all.filter((e) => e.kind === 'event');
  const doneOn = (t: Task) =>
    t.done && !t.rrule && !!t.doneAt && wallOf(Date.parse(t.doneAt), zone).day === today;
  // Of a repeating one, today's: `tasks` has moved on to the next.
  const repeated = all.filter((e) => e.kind === 'task' && e.repeats && e.done && e.day === today);
  return {
    today,
    events: events.filter((e) => e.day <= today && e.endDay >= today),
    tomorrow: events.filter((e) => e.day === next),
    tasks: list.filter((t) => !t.done && t.day && t.day <= today),
    doneToday: list.filter(doneOn).length + repeated.length,
    problem: googleState(account) === 'expired' ? 'Google wants you to sign in again.' : problem,
  };
}

/** "Call the dentist, tomorrow at 3:00 PM". */
function said(sdk: Sdk, q: Quick, now = Date.now()): string {
  if (!q.day) return q.title;
  const today = wallOf(now, zoneOf(sdk)).day;
  const day =
    q.day === today
      ? 'today'
      : q.day === addDays(today, 1)
        ? 'tomorrow'
        : new Date(`${q.day}T12:00:00Z`).toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            timeZone: 'UTC',
          });
  const twelve = sdk.format.prefs?.timeFormat === '12h';
  const [h, m] = (q.time ?? '00:00').split(':') as [string, string];
  const time = twelve
    ? `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`
    : `${h}:${m}`;
  const repeat = q.rrule ? `, ${describeRule(q.rrule).replace(/^E/, 'e')}` : '';
  return `${q.title}, ${day}${q.time ? ` at ${time}` : ''}${repeat}`;
}

type Params = Record<string, Json>;
const text = (v: Json | undefined) => (typeof v === 'string' ? v : '');

/** An action of one person's own. What goes wrong in a way they can mend is said to them. */
const action =
  (run: (sdk: Sdk, user: Person, p: Params) => Promise<{ message?: string; data?: Json } | void>) =>
  async (_target: string | null, params: Params, { sdk, actor }: HandlerContext) => {
    try {
      const user = person(actor);
      const r = await run(sdk, user, params);
      changed();
      return { ok: true, ...r };
    } catch (err) {
      if (err instanceof PlannerError) return { ok: false, message: err.message };
      throw err;
    }
  };

const push = async (sdk: Sdk, user: string) => {
  const a = await sync.account(sdk, user);
  if (a && !a.expired) sync.soon(sdk, user);
};

export default defineModule({
  async onEnable(sdk) {
    sync = new Sync(changed);
    await sdk.status.set({ state: 'up' });
    // Reminders that came due while Colony was off go out right away.
    sdk.schedule.every('5s', async () => void ((await tick(sdk)) && changed()), {
      name: 'Reminders',
    });
    sdk.schedule.every('1m', () => sync.all(sdk), { name: 'Google Calendar' });
    sdk.schedule.every('12h', () => prune(sdk), { name: 'Old reminders' });
    if (await tick(sdk)) changed();
    // What changed in Google meanwhile, without waiting for the first minute to pass.
    sync.all(sdk).catch((err: Error) => sdk.log.warn(`First sync: ${err.message}`));
  },
  onDisable: () => sync.stop(),

  widgets: { planner: (_options, ctx) => answer(ctx) },
  pages: { planner: answer },
  services: {
    'planner-day': { today: async (args, { sdk, actor }) => day(sdk, whose(args, actor)) },
  },

  actions: {
    /** One line of text, from the quick-add box or from outside (an API key, later an AI). */
    add: action(async (sdk, user, p) => {
      const q = parseQuick(text(p.text), {
        now: Date.now(),
        zone: zoneOf(sdk),
        dayFirst: /^DD/.test(sdk.format.prefs?.dateFormat ?? ''),
      });
      const note = p.kind === 'note' && q.kind !== 'note';
      const d = draftOf(
        note
          ? { kind: 'note', body: text(p.text) }
          : q.kind === 'note'
            ? { kind: 'note', body: q.title }
            : { ...q, shared: p.shared === true },
      );
      const id = await create(sdk, user, d);
      await push(sdk, user.id);
      return { message: said(sdk, note ? { ...q, title: d.body, day: null } : q), data: { id } };
    }),
    save: action(async (sdk, user, p) => {
      const d = draftOf(p);
      const id = p.id
        ? await update(sdk, user, text(p.id), d, text(p.only) || undefined)
        : await create(sdk, user, d);
      await push(sdk, user.id);
      return { data: { id } };
    }),
    done: action(async (sdk, user, p) => {
      await setDone(sdk, user.id, text(p.id), text(p.key), p.done !== false);
      // A shared one is on its owner's Google calendar.
      await push(sdk, (await find(sdk, user.id, text(p.id))).owner);
    }),
    remove: action(async (sdk, user, p) => {
      await remove(sdk, user.id, text(p.id), text(p.only) || undefined);
      await push(sdk, user.id);
    }),
    dismiss: action((sdk, user, p) =>
      dismiss(sdk, user.id, text(p.alert), typeof p.minutes === 'number' ? p.minutes : null),
    ),
    prefs: action(async (sdk, user, p) => {
      if (!isTime(p.morning)) throw new PlannerError("That time doesn't exist.");
      await sdk.kv.set(`prefs:${user.id}`, { morning: p.morning });
      const { rows } = await sdk.db.query<{ id: string }>(
        `SELECT id FROM items WHERE owner = $1 AND day IS NOT NULL AND at IS NULL AND remind <> '{}'
           AND done_at IS NULL AND deleted_at IS NULL`,
        [user.id],
      );
      for (const { id } of rows) await plan(sdk, id);
    }),
    calendars: action((sdk, user, p) =>
      sync.choose(sdk, user.id, (p.shown ?? []) as string[], p.popups !== false),
    ),
    connect: action(async (sdk, user, p) => ({
      data: { url: await sync.google.begin(sdk, user.id, text(p.redirectUri)) },
    })),
    finish: action(async (sdk, user, p) => ({
      message: `Connected as ${await sync.finish(sdk, user.id, text(p.code), text(p.state))}.`,
    })),
    disconnect: action((sdk, user) => sync.disconnect(sdk, user.id)),
    // Admins only (see the manifest): whose app everyone signs in through.
    'google-app': action((sdk, _user, p) =>
      sync.google.setApp(sdk, text(p.clientId).trim(), text(p.clientSecret).trim()),
    ),
  },

  async search(query, { sdk, actor }) {
    if (!actor?.id || query.trim().length < 2) return [];
    const found = await search(sdk, actor.id, query.trim());
    return found.map((i) => ({
      title: i.title || i.body.slice(0, 80),
      subtitle:
        i.kind === 'note'
          ? 'Note'
          : `${i.kind === 'event' ? 'Event' : i.done_at ? 'To-do, done' : 'To-do'}${i.day ? ` · ${i.day}${i.at ? ` ${i.at}` : ''}` : ''}`,
      icon: i.kind === 'note' ? 'note' : i.kind === 'event' ? 'calendar' : 'check',
      href: `/m/planner/calendar?item=${i.id}`,
    }));
  },
});
