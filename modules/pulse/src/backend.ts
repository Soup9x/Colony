import {
  defineModule,
  parseDnsServers,
  type ActionResult,
  type AttentionItem,
  type CheckResult,
  type Json,
  type Sdk,
} from '@colony/sdk';
import {
  barOf,
  describeUrl,
  dueNotice,
  LIMITS,
  NEW_HEALTH,
  newId,
  parseUrl,
  pauseOf,
  PAUSES,
  REPEAT_AS_SET,
  REPEATS,
  step,
  uptimeOf,
  type Bar,
  type Health,
  type Incident,
  type Monitor,
  type Pause,
  type Period,
  type Uptime,
} from './monitors.ts';

/**
 * Pulse: uptime monitoring. A monitor is a name and an address. The checking is done by the
 * core (`sdk.checks`: a web request, ping, port or DNS check on an interval; Pulse only ever sees up/down and timings). Every
 * 30 seconds Pulse reads the results and
 *
 * - writes each new one to metrics (`pulse.up` 1/0 and `pulse.response_ms`, tagged with the
 *   monitor), which is where uptime percentages and charts come from;
 * - decides up or down (down after a few failed checks in a row), reports it as the status
 *   of `pulse:<id>`, publishes `monitor.down` / `monitor.recovered`, keeps a list of
 *   incidents and, unless turned off or paused, notifies: once, or again every so often.
 *
 * Monitors are added and removed with actions, from the Pulse page.
 */

const K = { monitor: 'monitor:', health: 'health:', incident: 'incident:' };

const monitors = new Map<string, Monitor>();
const health = new Map<string, Health>();
let incidents: Incident[] = [];
const uptimeCache = new Map<string, { at: number; value: Uptime }>();
const barsCache = new Map<string, { at: number; value: Bars }>();
const UPTIME_TTL_MS = 5 * 60_000;

/** What was read from the metrics is out of date. */
function forget(id: string) {
  uptimeCache.delete(id);
  barsCache.delete(id);
}

const checkKey = (id: string) => `m:${id}`;
const subject = (id: string) => `pulse:${id}`;
const incidentKey = (i: Incident) => `${K.incident}${i.from}:${i.monitorId}`;

interface Settings {
  dnsServer?: string;
  failures?: number;
  notify?: boolean;
  repeatMin?: number;
}

const isRepeat = (v: unknown): v is number => REPEATS.some(([min]) => min === v);

async function settings(sdk: Sdk) {
  const s = await sdk.settings.get<Settings>().catch(() => ({}) as Settings);
  const failures = Number.isInteger(s.failures) ? Math.min(10, Math.max(1, s.failures!)) : 2;
  const typed = typeof s.dnsServer === 'string' ? s.dnsServer.trim() : '';
  const dnsServer = parseDnsServers(typed)?.text ?? null;
  return {
    failures,
    notify: s.notify !== false,
    repeatMin: isRepeat(s.repeatMin) ? s.repeatMin : 0,
    dnsServer,
    dnsInvalid: !!typed && !dnsServer,
  };
}

/** Ask the core to check a monitor; asking again with the same key also keeps the check alive. */
const watch = (sdk: Sdk, m: Monitor, dnsServer: string | null) =>
  sdk.checks.watch(checkKey(m.id), {
    url: m.url,
    intervalSec: m.intervalSec,
    ...(dnsServer ? { dnsServer } : {}),
  });

async function load(sdk: Sdk) {
  monitors.clear();
  health.clear();
  uptimeCache.clear();
  barsCache.clear();
  for (const { value } of await sdk.kv.list(K.monitor)) {
    const m = value as unknown as Monitor;
    if (m && typeof m.id === 'string' && typeof m.url === 'string') monitors.set(m.id, m);
  }
  for (const { key, value } of await sdk.kv.list(K.health)) {
    const id = key.slice(K.health.length);
    if (monitors.has(id)) health.set(id, value as unknown as Health);
    else await sdk.kv.delete(key);
  }
  incidents = (await sdk.kv.list(K.incident))
    .map((r) => r.value as unknown as Incident)
    .filter((i) => i && typeof i.from === 'string')
    .sort((a, b) => b.from.localeCompare(a.from));
}

async function openIncident(sdk: Sdk, m: Monitor, h: Health) {
  const i: Incident = {
    monitorId: m.id,
    name: m.name,
    from: h.since ?? new Date().toISOString(),
    to: null,
    reason: h.reason,
  };
  incidents.unshift(i);
  await sdk.kv.set(incidentKey(i), i as unknown as Json);
  for (const old of incidents.splice(LIMITS.incidents)) await sdk.kv.delete(incidentKey(old));
}

/** Close the monitor's open incident; returns how long it lasted. */
async function closeIncident(sdk: Sdk, id: string, at: string): Promise<number | null> {
  const i = incidents.find((x) => x.monitorId === id && x.to === null);
  if (!i) return null;
  i.to = at;
  await sdk.kv.set(incidentKey(i), i as unknown as Json);
  return Math.max(0, Math.round((Date.parse(at) - Date.parse(i.from)) / 1000));
}

const turns = new Map<string, Promise<unknown>>();

/** One at a time per monitor: the tick and "Check now" must not both count the same result. */
function inTurn<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const p = (turns.get(id) ?? Promise.resolve()).then(fn);
  const done = p
    .catch(() => {})
    .then(() => {
      if (turns.get(id) === done) turns.delete(id);
    });
  turns.set(id, done);
  return p;
}

type Known = Awaited<ReturnType<typeof settings>>;

/** Notify about a monitor that is down, if it's time to and its alerts aren't paused. */
async function announce(sdk: Sdk, id: string, { notify, repeatMin }: Known, justNow: boolean) {
  const m = monitors.get(id);
  const h = health.get(id);
  const now = Date.now();
  if (!notify || !m || !h || pauseOf(m, now)) return;
  const due = dueNotice(h, m.repeatMin ?? repeatMin, now);
  if (!due) return;
  const downFor = h.since ? sdk.format.duration(Math.max(0, now - Date.parse(h.since))) : null;
  await sdk.notify({
    title: due === 'again' ? `${m.name} is still down` : `${m.name} is down`,
    body:
      `${describeUrl(m.url)}: ${h.reason ?? 'no answer'}` +
      (justNow || !downFor ? '' : `. Down for ${downFor}`),
    severity: 'critical',
    subject: subject(id),
    // The same one again, should Colony stop before it's written down that it went out.
    dedupKey: `pulse:${id}:down:${h.since}${due === 'again' ? `:${h.toldAt ?? ''}` : ''}`,
  });
  // Removed while this was running: don't bring it back.
  if (!monitors.has(id)) return;
  const told: Health = { ...h, toldAt: new Date(now).toISOString() };
  health.set(id, told);
  await sdk.kv.set(`${K.health}${id}`, told as unknown as Json);
}

/** Read a monitor's result from the core; act on it when it's one not seen before. */
const settle = (sdk: Sdk, id: string, known: Known) =>
  inTurn(id, async () => {
    const { failures, notify, dnsServer } = known;
    const m = monitors.get(id);
    if (!m) return null;
    const r = await watch(sdk, m, dnsServer);
    const prev = health.get(m.id) ?? NEW_HEALTH;
    if (!r.checkedAt || r.checkedAt === prev.checkedAt) {
      await announce(sdk, id, known, false);
      return r;
    }
    const tags = { monitor: m.id };
    // A check Colony couldn't do counts neither for nor against the uptime.
    if (r.state !== 'unknown')
      await sdk.metrics.write([
        { key: 'pulse.up', value: r.state === 'up' ? 1 : 0, time: r.checkedAt, tags },
        ...(r.state === 'up' && r.responseMs !== null
          ? [{ key: 'pulse.response_ms', value: r.responseMs, time: r.checkedAt, tags }]
          : []),
      ]);
    const { health: next, transition } = step(prev, r, failures);
    // Removed while this was running: don't bring it back.
    if (!monitors.has(m.id)) return r;
    health.set(m.id, next);
    await sdk.kv.set(`${K.health}${m.id}`, next as unknown as Json);
    if (next.state !== prev.state) {
      await sdk.status.set({
        subject: subject(m.id),
        state: next.state,
        ...(next.reason ? { reason: `${m.name}: ${next.reason}` } : {}),
      });
    }
    // The bars show it now, not when what was read before is too old.
    if (transition) forget(m.id);
    if (transition === 'down') {
      await openIncident(sdk, m, next);
      await sdk.events.publish(
        'monitor.down',
        { id: m.id, name: m.name, url: m.url, reason: next.reason },
        { subject: subject(m.id) },
      );
    } else if (transition === 'recovered') {
      const downForSec = await closeIncident(sdk, m.id, next.since ?? r.checkedAt);
      await sdk.events.publish(
        'monitor.recovered',
        { id: m.id, name: m.name, url: m.url, ...(downForSec === null ? {} : { downForSec }) },
        { subject: subject(m.id) },
      );
      // An outage nobody was told about has no end to tell either.
      const paused = pauseOf(monitors.get(m.id) ?? m, Date.now());
      if (notify && !paused && prev.toldAt !== null)
        await sdk.notify({
          title: `${m.name} is up again`,
          body:
            downForSec === null
              ? describeUrl(m.url)
              : `${describeUrl(m.url)}: it was down for ${sdk.format.duration(downForSec * 1000)}`,
          severity: 'info',
          subject: subject(m.id),
          dedupKey: `pulse:${m.id}:up:${next.since}`,
        });
    }
    await announce(sdk, id, known, transition === 'down');
    return r;
  });

/** Read the core's results. */
export async function tick(sdk: Sdk) {
  if (sdk.mock || monitors.size === 0) return;
  const known = await settings(sdk);
  for (const id of [...monitors.keys()]) {
    try {
      await settle(sdk, id, known);
    } catch (err) {
      sdk.log.warn('could not update a monitor', { monitor: id, error: (err as Error).message });
    }
  }
}

/** Check a monitor now. The result counts like any other. */
async function checkNow(sdk: Sdk, m: Monitor, known: Known): Promise<CheckResult | null> {
  // The core drops checks nobody asked about for a day: make sure it has this one.
  await watch(sdk, m, known.dnsServer);
  await sdk.checks.run(checkKey(m.id));
  const r = await settle(sdk, m.id, known);
  forget(m.id);
  return r;
}

/** "Check all" answers after this long; what is still running counts when it's done. */
const ALL_WAIT_MS = 40_000;

async function checkAll(sdk: Sdk, known: Known): Promise<string> {
  const all = [...monitors.values()];
  const passed: string[] = [];
  const failed: string[] = [];
  const runs = all.map(async (m) => {
    const r = await checkNow(sdk, m, known).catch(() => null);
    (r?.state === 'up' ? passed : failed).push(m.name);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(runs),
    new Promise((done) => (timer = setTimeout(done, ALL_WAIT_MS))),
  ]);
  clearTimeout(timer);
  const left = all.length - passed.length - failed.length;
  const names = failed.slice(0, 5).join(', ') + (failed.length > 5 ? ' and more' : '');
  return [
    failed.length
      ? `${passed.length} of ${all.length} monitors passed. Not passed: ${names}.`
      : left
        ? `${passed.length} of ${all.length} monitors passed so far.`
        : all.length === 1
          ? `${all[0]!.name} passed.`
          : `All ${all.length} monitors passed.`,
    ...(left ? [`Still checking ${left}.`] : []),
  ].join(' ');
}

async function uptime(sdk: Sdk, id: string): Promise<Uptime> {
  const hit = uptimeCache.get(id);
  // Nothing measured yet: the first check may be in at any moment.
  if (hit && hit.value.d1 !== null && Date.now() - hit.at < UPTIME_TTL_MS) return hit.value;
  const now = Date.now();
  const q = (days: number, resolution: '5m' | '1h') =>
    sdk.metrics
      .query({
        key: 'pulse.up',
        from: new Date(now - days * 86400_000).toISOString(),
        resolution,
        agg: 'avg',
        tags: { monitor: id },
      })
      .catch(() => []);
  const [day, month] = await Promise.all([q(1, '5m'), q(30, '1h')]);
  const value = uptimeOf(day, month, now);
  uptimeCache.set(id, { at: Date.now(), value });
  return value;
}

export type Bars = Record<Period, Bar>;

/** The status bars of the Pulse page. */
async function bars(sdk: Sdk, id: string): Promise<Bars> {
  const hit = barsCache.get(id);
  if (hit && Date.now() - hit.at < UPTIME_TTL_MS) return hit.value;
  const now = Date.now();
  const q = (key: string) =>
    sdk.metrics
      .query({
        key,
        from: new Date(now - 31 * 86400_000).toISOString(),
        resolution: '1h',
        agg: 'avg',
        tags: { monitor: id },
      })
      .catch(() => []);
  const [up, ms] = await Promise.all([q('pulse.up'), q('pulse.response_ms')]);
  const of = (p: Period) => barOf(p, up, ms, now);
  const value = { '24h': of('24h'), '7d': of('7d'), '30d': of('30d') };
  if (up.length) barsCache.set(id, { at: now, value });
  return value;
}

export interface MonitorView extends Monitor, Omit<Health, 'fails' | 'failingSince' | 'toldAt'> {
  uptime: Uptime;
}

async function view(sdk: Sdk, m: Monitor): Promise<MonitorView> {
  const {
    fails: _fails,
    failingSince: _failingSince,
    toldAt: _toldAt,
    ...h
  } = health.get(m.id) ?? NEW_HEALTH;
  return { ...m, pause: pauseOf(m, Date.now()), ...h, uptime: await uptime(sdk, m.id) };
}

/** Down first, then by name. */
const order = (a: MonitorView, b: MonitorView) =>
  Number(b.state === 'down') - Number(a.state === 'down') || a.name.localeCompare(b.name);

async function views(sdk: Sdk): Promise<MonitorView[]> {
  return (await Promise.all([...monitors.values()].map((m) => view(sdk, m)))).sort(order);
}

const RANGES = { '24h': 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;
const rangeOf = (v: Json | undefined): Range =>
  typeof v === 'string' && v in RANGES ? (v as Range) : '24h';

export interface Response {
  range: Range;
  x: number[];
  ms: number[];
}

async function response(sdk: Sdk, id: string, range: Range): Promise<Response> {
  const rows = await sdk.metrics
    .query({
      key: 'pulse.response_ms',
      from: new Date(Date.now() - RANGES[range] * 86400_000).toISOString(),
      resolution: range === '24h' ? '5m' : '1h',
      agg: 'avg',
      tags: { monitor: id },
    })
    .catch(() => []);
  rows.sort((a, b) => a.time.localeCompare(b.time));
  return {
    range,
    x: rows.map((p) => Math.round(Date.parse(p.time) / 1000)),
    ms: rows.map((p) => Math.round(p.value)),
  };
}

export interface ListData {
  monitors: MonitorView[];
}
export interface MonitorData {
  monitor: MonitorView | null;
  response: Response | null;
  /** False when there are no monitors at all (the widget says how to add one). */
  any: boolean;
}
export interface PageData extends ListData {
  /** By monitor id. */
  bars: Record<string, Bars>;
  /** Newest first: all that are kept, as the bars show them too. */
  incidents: Incident[];
  limit: number;
  /** The DNS servers from the settings, in order; null: the Colony server's own. */
  dnsServer: string | null;
  /** The settings hold something that isn't a list of DNS servers' addresses, so none is used. */
  dnsInvalid: boolean;
  /** What the settings say about notifying: at all, and how often while a monitor stays down. */
  notify: boolean;
  repeatMin: number;
}

const fail = (message: string): ActionResult => ({ ok: false, message });

async function save(sdk: Sdk, m: Monitor) {
  monitors.set(m.id, m);
  await sdk.kv.set(`${K.monitor}${m.id}`, m as unknown as Json);
  // Start checking now rather than at the next tick.
  await watch(sdk, m, (await settings(sdk)).dnsServer);
}

const intervalOf = (v: Json | undefined, fallback: number) =>
  typeof v === 'number' && Number.isInteger(v) ? Math.min(3600, Math.max(30, v)) : fallback;

/** The monitor with `repeatMin` as asked; what isn't a choice leaves it as it was. */
function withRepeat(m: Monitor, v: Json | undefined): Monitor {
  if (v === REPEAT_AS_SET) {
    const { repeatMin: _old, ...rest } = m;
    return rest;
  }
  return isRepeat(v) ? { ...m, repeatMin: v } : m;
}

/** Pause or resume the alerts of one monitor, or of all of them; returns whose. */
async function setPause(sdk: Sdk, id: string, pause: Pause | null): Promise<Monitor[]> {
  const chosen = [...monitors.values()].filter((m) => !id || m.id === id);
  for (const { id: each } of chosen) {
    // As it is now: someone may have changed or removed it meanwhile.
    const m = monitors.get(each);
    if (!m) continue;
    const next = { ...m, pause };
    monitors.set(each, next);
    await sdk.kv.set(`${K.monitor}${each}`, next as unknown as Json);
  }
  return chosen;
}

function mockMonitors(): MonitorView[] {
  const now = Date.now();
  const make = (
    id: string,
    name: string,
    down: boolean,
    ms: number,
    d: number,
    url = `https://${id}.example.com/`,
  ): MonitorView => ({
    id,
    name,
    url,
    intervalSec: 60,
    createdAt: new Date(now - 40 * 86400_000).toISOString(),
    state: down ? 'down' : 'up',
    since: new Date(now - (down ? 12 : 9000) * 60_000).toISOString(),
    reason: down ? 'Connection refused' : null,
    httpStatus: down || !url.startsWith('http') ? null : 200,
    responseMs: down ? null : ms,
    checkedAt: new Date(now - 20_000).toISOString(),
    uptime: {
      d1: down ? 0.991 : d,
      d7: d,
      d30: d,
    },
  });
  return [
    make('photos', 'Photos', true, 0, 0.9987),
    make('files', 'Files', false, 41, 1),
    make('media', 'Media server', false, 18, 0.9996),
    make('wiki', 'Wiki', false, 93, 1),
    make('router', 'Router', false, 1, 1, 'ping://192.168.1.1'),
  ];
}

/** For "Needs attention": the monitors that are down, by name. */
function attention(): AttentionItem[] {
  return [...monitors.values()].flatMap((m) => {
    const h = health.get(m.id);
    if (h?.state !== 'down') return [];
    return [
      {
        key: m.id,
        title: `${m.name} is down`,
        detail: [
          h.reason ?? 'No answer',
          describeUrl(m.url),
          ...(pauseOf(m, Date.now()) ? ['alerts paused'] : []),
        ].join(' · '),
        severity: 'critical' as const,
        ...(h.since ? { since: h.since } : {}),
        href: '/m/pulse/overview',
        subject: subject(m.id),
      },
    ];
  });
}

export default defineModule({
  attention,

  async onEnable(sdk) {
    await load(sdk);
    sdk.schedule.every('30s', () => tick(sdk), { name: 'tick' });
  },

  async onUninstall(sdk) {
    // Checks go with the module; a status has no "forget", so say we no longer know.
    for (const id of monitors.keys())
      await sdk.status.set({ subject: subject(id), state: 'unknown' }).catch(() => {});
  },

  widgets: {
    async list(_options, { sdk }): Promise<ListData> {
      return { monitors: await views(sdk) };
    },
    async monitor(options, { sdk }): Promise<MonitorData> {
      const all = await views(sdk);
      const wanted = typeof options.monitor === 'string' ? options.monitor : '';
      const monitor = wanted ? (all.find((m) => m.id === wanted) ?? null) : (all[0] ?? null);
      return {
        monitor,
        response: monitor ? await response(sdk, monitor.id, rangeOf(options.range)) : null,
        any: all.length > 0,
      };
    },
  },

  pages: {
    async overview({ sdk }): Promise<PageData> {
      const { dnsServer, dnsInvalid, notify, repeatMin } = await settings(sdk);
      return {
        notify,
        repeatMin,
        dnsServer,
        dnsInvalid,
        monitors: await views(sdk),
        bars: Object.fromEntries(
          await Promise.all([...monitors.keys()].map(async (id) => [id, await bars(sdk, id)])),
        ) as Record<string, Bars>,
        incidents,
        limit: LIMITS.monitors,
      };
    },
  },

  lookups: {
    monitors(query) {
      const q = query.trim().toLowerCase();
      return [...monitors.values()]
        .filter(
          (m) =>
            !q || m.name.toLowerCase().includes(q) || describeUrl(m.url).toLowerCase().includes(q),
        )
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((m) => ({ label: m.name, detail: describeUrl(m.url), value: { monitor: m.id } }));
    },
  },

  actions: {
    async add(_target, params, { sdk }): Promise<ActionResult> {
      const name = String(params.name ?? '').trim();
      if (!name) return fail('Give the monitor a name.');
      const parsed = parseUrl(String(params.url ?? ''));
      if ('error' in parsed) return fail(parsed.error);
      if (monitors.size >= LIMITS.monitors)
        return fail(`Pulse can watch at most ${LIMITS.monitors} addresses.`);
      const added: Monitor = {
        id: newId(name, monitors.keys()),
        name,
        url: parsed.url,
        intervalSec: intervalOf(params.intervalSec, LIMITS.defaultIntervalSec),
        createdAt: new Date().toISOString(),
      };
      const m = withRepeat(added, params.repeatMin);
      await save(sdk, m);
      return { ok: true, message: `Watching ${m.name}.`, data: { id: m.id } };
    },

    async update(_target, params, { sdk }): Promise<ActionResult> {
      const old = monitors.get(String(params.id ?? ''));
      if (!old) return fail('That monitor is gone.');
      const next: Monitor = withRepeat({ ...old }, params.repeatMin);
      if (typeof params.name === 'string') {
        if (!params.name.trim()) return fail('Give the monitor a name.');
        next.name = params.name.trim();
      }
      if (typeof params.url === 'string') {
        const parsed = parseUrl(params.url);
        if ('error' in parsed) return fail(parsed.error);
        next.url = parsed.url;
      }
      next.intervalSec = intervalOf(params.intervalSec, old.intervalSec);
      await save(sdk, next);
      return { ok: true, message: `Saved ${next.name}.` };
    },

    /** One monitor, or all of them. */
    async check(_target, params, { sdk }): Promise<ActionResult> {
      if (sdk.mock) return fail('This is example data: nothing is checked.');
      const known = await settings(sdk);
      const id = String(params.monitor ?? '');
      if (!id) {
        if (!monitors.size) return fail('There are no monitors yet.');
        return { ok: true, message: await checkAll(sdk, known) };
      }
      const m = monitors.get(id);
      if (!m) return fail('That monitor is gone.');
      const r = await checkNow(sdk, m, known);
      if (!r?.checkedAt) return fail(`Colony couldn't check ${m.name}. Try again in a moment.`);
      const state = r.state;
      const message =
        state === 'up'
          ? `${m.name} answered${r.responseMs === null ? '' : r.responseMs < 1 ? ' in less than 1 ms' : ` in ${r.responseMs} ms`}.`
          : state === 'down'
            ? `${m.name} didn't pass the check: ${r.reason ?? 'no answer'}.`
            : `Colony can't check ${m.name}: ${r.reason ?? 'unknown reason'}.`;
      return { ok: true, message, data: { state } };
    },

    /** One monitor's alerts, or everyone's. Checks go on. */
    async pause(_target, params, { sdk }): Promise<ActionResult> {
      const minutes = typeof params.minutes === 'number' ? params.minutes : 60;
      if (!PAUSES.some(([min]) => min === minutes)) return fail('Pick one of the times.');
      const until = minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
      const id = String(params.monitor ?? '');
      const done = await setPause(sdk, id, { until });
      if (!done.length) return fail(id ? 'That monitor is gone.' : 'There are no monitors yet.');
      const whose = id ? `Alerts for ${done[0]!.name}` : 'Alerts for all monitors';
      return {
        ok: true,
        message: `${whose} are paused ${until ? `until ${sdk.format.dateTime(until)}` : 'until someone resumes them'}.`,
      };
    },

    async resume(_target, params, { sdk }): Promise<ActionResult> {
      const id = String(params.monitor ?? '');
      const done = await setPause(sdk, id, null);
      if (!done.length) return fail(id ? 'That monitor is gone.' : 'There are no monitors yet.');
      return {
        ok: true,
        message: `Alerts for ${id ? done[0]!.name : 'all monitors'} are on again.`,
      };
    },

    async remove(_target, params, { sdk }): Promise<ActionResult> {
      const id = String(params.id ?? '');
      const m = monitors.get(id);
      if (!m) return fail('That monitor is gone.');
      monitors.delete(id);
      health.delete(id);
      forget(id);
      await sdk.kv.delete(`${K.monitor}${id}`);
      await sdk.kv.delete(`${K.health}${id}`);
      await sdk.checks.remove(checkKey(id));
      await closeIncident(sdk, id, new Date().toISOString());
      await sdk.status.set({ subject: subject(id), state: 'unknown' });
      return { ok: true, message: `Stopped watching ${m.name}.` };
    },
  },

  mock: {
    widgets: {
      list: () => ({ monitors: mockMonitors() }),
      monitor: () => {
        const monitor = mockMonitors()[1]!;
        const now = Math.round(Date.now() / 1000);
        const x = Array.from({ length: 48 }, (_, i) => now - (47 - i) * 1800);
        return {
          monitor,
          response: { range: '24h', x, ms: x.map((_, i) => 38 + Math.round(8 * Math.sin(i / 3))) },
          any: true,
        };
      },
    },
  },
});
