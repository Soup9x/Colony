import {
  defineModule,
  type ActionResult,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type Sdk,
  type StatusState,
} from '@colony/sdk';
import {
  LIMITS,
  STATE_LABEL,
  byUrgency,
  keyOf,
  metricsOf,
  newId,
  newsOf,
  parseAddress,
  parseFailed,
  parseUnits,
  runtime,
  subjectOf,
  tagsOf,
  targetsOf,
  unitId,
  viewOf,
  type Entry,
  type Kept,
  type Reading,
  type UnitState,
  type UnitView,
} from './units.ts';

/**
 * UPS: uninterruptible power supplies. An admin adds each one on the UPS page and picks the
 * one device that reads it (an entry, in kv). The module tells the core which agent reads
 * what (`sdk.agents.setTargets`); that agent's `ups` collector asks NUT's upsd or apcupsd,
 * on its own host or at the address given, and readings arrive as `agent.sample` events
 * every 30 seconds. No other host is involved.
 *
 * A host can also have turned reading its own daemon on itself (`colony-agent settings --ups
 * on`): the UPSes it finds there are shown without being added.
 *
 * Every reading goes into metrics (charge, load, runtime, input voltage, power, on mains).
 * A change between mains and battery sets the status of `ups:<id>`, publishes `power.lost` /
 * `battery.depleted` / `power.restored` and, unless turned off, notifies, naming what the
 * UPS powers. The last reading per UPS is kept in kv, so widgets survive a restart.
 */

const KV = 'unit:';
const KV_ENTRY = 'entry:';
const entries = new Map<string, Entry>();
/** Last readings, by entry id or `<agentId>/<name>`. */
const kept = new Map<string, Kept>();
/** Why the last attempt failed, while it does: by entry id, or agent id for its own daemon. */
const errors = new Map<string, string>();
/** kv is written on a change of state, and otherwise at most this often. */
const SAVE_EVERY_MS = 5 * 60_000;
const saved = new Map<string, number>();
let agentCache: { at: number; list: AgentInfo[] } | null = null;

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

const STATUS: Record<UnitState, StatusState> = {
  online: 'up',
  onBattery: 'degraded',
  lowBattery: 'down',
  unknown: 'unknown',
};

function describe(r: Reading): string {
  const parts = [
    r.chargePct === null ? '' : `${Math.round(r.chargePct)}% charge`,
    r.runtimeSec === null ? '' : `${runtime(r.runtimeSec)} left`,
  ].filter(Boolean);
  return parts.join(', ');
}

async function save(sdk: Sdk, id: string, k: Kept, force: boolean) {
  const now = Date.now();
  if (!force && now - (saved.get(id) ?? 0) < SAVE_EVERY_MS) return;
  saved.set(id, now);
  await sdk.kv.set(`${KV}${id}`, k as unknown as Json);
}

async function forget(sdk: Sdk, id: string, k: Kept) {
  kept.delete(id);
  saved.delete(id);
  await sdk.kv.delete(`${KV}${id}`);
  // A status has no "forget": say we no longer know.
  await sdk.status.set({ subject: subjectOf(k, k.reading.name), state: 'unknown' }).catch(() => {});
}

async function notifyEnabled(sdk: Sdk) {
  const s = await sdk.settings
    .get<{ notify?: boolean }>()
    .catch(() => ({}) as { notify?: boolean });
  return s.notify !== false;
}

/** Names of the devices an entry powers; ones that were deleted are left out. */
async function deviceNames(sdk: Sdk): Promise<Map<number, string>> {
  const list = await sdk.devices.list().catch(() => []);
  return new Map(list.map((d) => [d.id, d.name]));
}
const namesOf = (e: Entry, names: Map<number, string>) =>
  e.powers.flatMap((id) => names.get(id) ?? []);

/** "nas, pve1, pve2 and 3 more". */
function listed(names: string[]): string {
  if (names.length <= 6) return names.join(', ');
  return `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`;
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'ups' || typeof s.agentId !== 'string') return;
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  const mine = [...entries.values()].filter((e) => e.agentId === s.agentId);
  if (s.error) {
    // Nothing could be read. Keep what was last known on show, with the reason.
    const why = String(s.error).slice(0, 300);
    errors.set(s.agentId, why);
    for (const e of mine) errors.set(e.id, why);
    return;
  }
  const failed = new Map(parseFailed(s.data).map((f) => [f.target, f.error]));
  const ownFailed = failed.get('');
  if (ownFailed) errors.set(s.agentId, ownFailed);
  else errors.delete(s.agentId);
  for (const e of mine) {
    const why = failed.get(e.id);
    if (why) errors.set(e.id, why);
  }

  const units = parseUnits(s.data);
  const agent = (await agents(sdk, 60_000).catch(() => [])).find((a) => a.id === s.agentId);
  for (const { target, ...reading } of units) {
    // A reading that was on its way when the UPS was removed or given to another device.
    const entry = target ? entries.get(target) : undefined;
    if (target && entry?.agentId !== s.agentId) continue;
    if (entry) errors.delete(entry.id);
    await onReading(sdk, s.agentId, agent, entry, reading, at);
  }

  // A UPS the host's own daemon no longer lists (unplugged, renamed) goes. An added one stays
  // until it is removed.
  if (ownFailed) return;
  const found = new Set(units.filter((u) => !u.target).map((u) => unitId(s.agentId, u.name)));
  for (const [id, k] of [...kept]) {
    if (!k.entry && k.agentId === s.agentId && !found.has(id)) await forget(sdk, id, k);
  }
}

async function onReading(
  sdk: Sdk,
  agentId: string,
  agent: AgentInfo | undefined,
  entry: Entry | undefined,
  reading: Reading,
  at: string,
) {
  const host = agent?.name ?? agentId;
  const onBattery = reading.state === 'onBattery' || reading.state === 'lowBattery';
  const prev = kept.get(entry?.id ?? unitId(agentId, reading.name));
  const news = newsOf(prev?.reading.state, reading.state);
  const next: Kept = {
    agentId,
    ...(entry ? { entry: entry.id } : {}),
    reading,
    at,
    // An unknown reading in the middle of an outage doesn't end the outage.
    batterySince: onBattery
      ? (prev?.batterySince ?? at)
      : reading.state === 'unknown'
        ? (prev?.batterySince ?? null)
        : null,
  };
  const id = keyOf(next);
  kept.set(id, next);
  const changed = prev?.reading.state !== reading.state;
  await save(sdk, id, next, changed);
  if (agent) await sdk.metrics.write(metricsOf(viewOf(agent, next, null), next, at));

  const subject = subjectOf(next, reading.name);
  const title = entry?.name ?? `${reading.name} on ${host}`;
  if (changed) {
    const detail = describe(reading);
    await sdk.status.set({
      subject,
      state: STATUS[reading.state],
      ...(reading.state === 'online' || reading.state === 'unknown'
        ? {}
        : { reason: `${title}: ${STATE_LABEL[reading.state]}${detail ? ` (${detail})` : ''}` }),
    });
  }
  if (!news.length) return;
  const powers = entry?.powers.length ? namesOf(entry, await deviceNames(sdk)) : [];
  const affected = powers.length ? `It powers ${listed(powers)}.` : '';
  const body = (...parts: string[]) => parts.filter(Boolean).join(' ');
  const numbers = describe(reading) ? `${describe(reading)}.` : '';
  const notify = await notifyEnabled(sdk);
  const base = { unit: id, name: entry?.name ?? reading.name, host, powers };
  for (const n of news) {
    if (n === 'power.restored') {
      const since = prev?.batterySince ? Date.parse(prev.batterySince) : NaN;
      const onBatterySec = Number.isNaN(since)
        ? null
        : Math.max(0, Math.round((Date.parse(at) - since) / 1000));
      await sdk.events.publish(
        n,
        { ...base, ...(onBatterySec === null ? {} : { onBatterySec }) },
        { subject },
      );
      if (notify)
        await sdk.notify({
          title: `${title} is back on mains`,
          body: body(
            onBatterySec === null ? '' : `It ran on battery for ${runtime(onBatterySec)}.`,
            numbers,
          ),
          severity: 'info',
          subject,
          dedupKey: `${subject}:restored:${at}`,
        });
      continue;
    }
    await sdk.events.publish(
      n,
      { ...base, chargePct: reading.chargePct, runtimeSec: reading.runtimeSec },
      { subject },
    );
    if (notify)
      await sdk.notify({
        title: n === 'power.lost' ? `${title} is on battery` : `${title}: the battery is low`,
        body: body(numbers || 'The mains power is out.', affected),
        severity: n === 'power.lost' ? 'warning' : 'critical',
        subject,
        dedupKey: `${subject}:${n}:${next.batterySince}`,
      });
  }
}

/** Drop what hosts found by themselves once they are gone or no longer read a UPS. */
async function prune(sdk: Sdk) {
  const list = await agents(sdk, 0);
  const reading = new Set(list.filter((a) => a.collectors.includes('ups')).map((a) => a.id));
  for (const [id, k] of [...kept]) {
    if (!k.entry && !reading.has(k.agentId)) await forget(sdk, id, k);
  }
  for (const id of [...errors.keys()]) if (!reading.has(id) && !entries.has(id)) errors.delete(id);
}

/** Tell the core which agent reads which UPS. */
const sync = (sdk: Sdk) => sdk.agents.setTargets('ups', targetsOf(entries.values()));

/** Stands in for a reading device that was deleted, so its UPS still shows with the reason. */
const goneAgent = (id: string): AgentInfo => ({
  id,
  name: 'a deleted device',
  hostname: null,
  os: null,
  online: false,
  lastSeenAt: null,
  allowActions: false,
  deviceId: null,
  collectors: [],
});

async function views(sdk: Sdk): Promise<UnitView[]> {
  const byId = new Map((await agents(sdk)).map((a) => [a.id, a]));
  const names = entries.size ? await deviceNames(sdk) : new Map<number, string>();
  const out: UnitView[] = [];
  for (const k of kept.values()) {
    const a = byId.get(k.agentId);
    if (!k.entry) {
      if (a) out.push(viewOf(a, k, errors.get(a.id) ?? null));
      continue;
    }
    const e = entries.get(k.entry);
    if (!e) continue;
    const added = { name: e.name, powers: namesOf(e, names) };
    out.push(viewOf(a ?? goneAgent(k.agentId), k, problemOf(e, a), added));
  }
  return out.sort(byUrgency);
}

/** Why an added UPS has no fresh reading, in words an admin can act on; null when it has. */
function problemOf(e: Entry, a: AgentInfo | undefined): string | null {
  if (!a) return 'The device that read it is gone. Choose another one.';
  const why = blockedOn(a);
  if (why) return why;
  if (!a.online) return `The agent on ${a.name} is offline.`;
  return errors.get(e.id) ?? null;
}

/** Why this agent can't read an added UPS at all. */
function blockedOn(a: AgentInfo): string | null {
  switch (a.targets?.ups) {
    case 'refused':
      return `${a.name} refuses to read a UPS. To allow it, run there: colony-agent settings --ups auto`;
    case 'outdated':
      return `The agent on ${a.name} is too old for this. Update it first.`;
    default:
      return null;
  }
}

/** Added UPSes without a reading yet, and hosts whose own daemon doesn't answer. */
async function waiting(sdk: Sdk, wanted?: Json): Promise<Waiting[]> {
  const list = await agents(sdk);
  const byId = new Map(list.map((a) => [a.id, a]));
  const added = [...entries.values()]
    .filter((e) => !kept.has(e.id))
    .map((e) => ({ id: e.id, name: e.name, error: problemOf(e, byId.get(e.agentId)) }));
  if (typeof wanted === 'string' && wanted) return added.filter((w) => w.id === wanted);
  const have = new Set([...kept.values()].filter((k) => !k.entry).map((k) => k.agentId));
  const own = list
    .filter((a) => errors.has(a.id) && !have.has(a.id))
    .map((a) => ({ id: a.id, name: a.name, error: errors.get(a.id)! }));
  return [...added, ...own];
}

function pick(all: UnitView[], id: Json | undefined) {
  if (typeof id === 'string' && id) return all.find((u) => u.id === id) ?? null;
  return all[0] ?? null;
}

const RANGES = { '24h': 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;
const rangeOf = (v: Json | undefined): Range =>
  typeof v === 'string' && v in RANGES ? (v as Range) : '24h';

export interface History {
  range: Range;
  x: number[];
  charge: (number | null)[];
  load: (number | null)[];
}

export async function history(sdk: Sdk, u: UnitView, range: Range): Promise<History> {
  const from = new Date(Date.now() - RANGES[range] * 86400_000).toISOString();
  const k = kept.get(u.id);
  const tags = k ? tagsOf(k) : { agent: u.agentId, ups: u.name };
  const rows = await Promise.all(
    (['ups.charge', 'ups.load'] as const).map((key) =>
      sdk.metrics
        .query({ key, from, resolution: range === '24h' ? '5m' : '1h', agg: 'avg', tags })
        .catch(() => []),
    ),
  );
  const times = [...new Set(rows.flatMap((r) => r.map((p) => p.time)))].sort();
  const maps = rows.map((r) => new Map(r.map((p) => [p.time, p.value])));
  const round = (v: number | undefined) => (v === undefined ? null : Math.round(v * 10) / 10);
  return {
    range,
    x: times.map((t) => Math.round(Date.parse(t) / 1000)),
    charge: times.map((t) => round(maps[0]!.get(t))),
    load: times.map((t) => round(maps[1]!.get(t))),
  };
}

export interface Waiting {
  id: string;
  name: string;
  error: string | null;
}
export interface StatusData {
  unit: UnitView | null;
  /** When there is no unit: UPSes without a reading, and why. */
  waiting: Waiting[];
}
export interface HistoryData extends StatusData {
  history: History | null;
}
export interface DeviceData {
  /** The UPSes this device reads or runs on. */
  units: UnitView[];
  history: History | null;
  error: string | null;
  /** Nothing to show here: the device's page leaves the section out. */
  empty: boolean;
}
/** An added UPS on the page: how it is set up, its reading and what is wrong. */
export interface EntryView extends Entry {
  reader: string;
  view: UnitView | null;
  problem: string | null;
}
export interface PageData {
  entries: EntryView[];
  /** UPSes hosts found by themselves (turned on on the host). */
  found: UnitView[];
  /** Devices with an agent, to choose the reader from; `blocked` says why one can't. */
  readers: { id: string; name: string; online: boolean; blocked: string | null }[];
  devices: { id: number; name: string }[];
}

const fail = (message: string): ActionResult => ({ ok: false, message });

/** An entry from an action's params over what it was (`old`), or what is wrong with them. */
async function entryFrom(
  sdk: Sdk,
  params: Record<string, Json>,
  old: Entry | null,
): Promise<Omit<Entry, 'id'> | string> {
  const str = (k: keyof Entry) =>
    typeof params[k] === 'string' ? (params[k] as string).trim() : ((old?.[k] as string) ?? '');
  const name = str('name');
  if (!name) return 'Give the UPS a name.';
  const source = str('source') === 'apcupsd' ? 'apcupsd' : 'nut';
  const parsed = parseAddress(str('address'), source);
  if ('error' in parsed) return parsed.error;
  // apcupsd watches one UPS, so there is no name to give.
  const unit = source === 'nut' ? str('unit') : '';
  if (!/^[A-Za-z0-9._-]{0,64}$/.test(unit))
    return 'A UPS name on a NUT server has only letters, digits, "-", "_" and ".".';
  const agentId = str('agentId');
  const agent = (await agents(sdk, 0)).find((a) => a.id === agentId);
  if (!agent) return 'Choose the device that reads it.';
  const blocked = blockedOn(agent);
  if (blocked && agentId !== old?.agentId) return blocked;

  const others = [...entries.values()].filter((e) => e !== old);
  if (others.length >= LIMITS.entries) return `At most ${LIMITS.entries} UPSes can be added.`;
  if (others.filter((e) => e.agentId === agentId).length >= LIMITS.perAgent)
    return `One device can read at most ${LIMITS.perAgent} UPSes.`;
  const same = others.find(
    (e) =>
      e.agentId === agentId &&
      e.source === source &&
      e.address === parsed.address &&
      e.unit === unit,
  );
  if (same) return `That UPS is already added, as ${same.name}.`;
  const powers = Array.isArray(params.powers)
    ? [...new Set(params.powers.filter((v): v is number => Number.isInteger(v)))]
    : (old?.powers ?? []);
  return {
    name,
    agentId,
    source,
    address: parsed.address,
    unit,
    powers: powers.slice(0, LIMITS.powers),
  };
}

async function store(sdk: Sdk, e: Entry) {
  entries.set(e.id, e);
  await sdk.kv.set(`${KV_ENTRY}${e.id}`, e as unknown as Json);
  await sync(sdk);
}

const MOCK_UNIT: UnitView = {
  id: 'rack-ups',
  title: 'Rack UPS',
  powers: ['nas', 'pve-01'],
  agentId: 'rack',
  host: 'rack-01',
  deviceId: null,
  online: true,
  name: 'ups',
  source: 'nut',
  model: 'Smart-UPS 1500',
  state: 'online',
  flags: ['OL'],
  replaceBattery: false,
  chargePct: 100,
  runtimeSec: 2520,
  loadPct: 24,
  inputV: 231,
  outputV: 230,
  batteryV: 27.2,
  powerW: 240,
  nominalW: 1000,
  at: new Date(0).toISOString(),
  batterySince: null,
  error: null,
};

export default defineModule({
  async onEnable(sdk) {
    entries.clear();
    kept.clear();
    errors.clear();
    saved.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV_ENTRY)) {
      const e = value as unknown as Entry;
      if (e && typeof e.id === 'string' && typeof e.agentId === 'string') entries.set(e.id, e);
    }
    for (const { value } of await sdk.kv.list(KV)) {
      const k = value as unknown as Kept;
      if (!k || typeof k.agentId !== 'string' || typeof k.reading?.name !== 'string') continue;
      if (!k.entry || entries.has(k.entry)) kept.set(keyOf(k), k);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    await sync(sdk);
    sdk.schedule.every('1h', () => prune(sdk), { name: 'prune' });
  },

  async onDisable(sdk) {
    // The newest state, for the next start.
    for (const [id, k] of kept)
      await sdk.kv.set(`${KV}${id}`, k as unknown as Json).catch(() => {});
  },

  widgets: {
    async status(options, { sdk }): Promise<StatusData> {
      const unit = pick(await views(sdk), options.unit);
      return { unit, waiting: unit ? [] : await waiting(sdk, options.unit) };
    },
    async history(options, { sdk }): Promise<HistoryData> {
      const unit = pick(await views(sdk), options.unit);
      return {
        unit,
        waiting: unit ? [] : await waiting(sdk, options.unit),
        history: unit ? await history(sdk, unit, rangeOf(options.range)) : null,
      };
    },
  },

  deviceSections: {
    async device(device, { sdk }): Promise<DeviceData> {
      const units = (await views(sdk)).filter(
        (u) =>
          (device.agentId !== null && u.agentId === device.agentId) ||
          entries.get(u.id)?.powers.includes(device.id),
      );
      return {
        units,
        history: units[0] ? await history(sdk, units[0], '24h') : null,
        error: (device.agentId && errors.get(device.agentId)) || null,
        // A UPS added for this device to read, or powering it, belongs here before its
        // first reading too.
        empty:
          !units.length &&
          !(device.agentId && errors.has(device.agentId)) &&
          ![...entries.values()].some(
            (e) => e.agentId === device.agentId || e.powers.includes(device.id),
          ),
      };
    },
  },

  lookups: {
    async units(query, { sdk }) {
      const q = query.trim().toLowerCase();
      const all = await views(sdk);
      const unread = [...entries.values()]
        .filter((e) => !kept.has(e.id))
        .map((e) => ({ id: e.id, title: e.name, host: '', model: 'No reading yet' }));
      return [...all, ...unread]
        .filter((u) => !q || `${u.title} ${u.host} ${u.model}`.toLowerCase().includes(q))
        .map((u) => ({ label: u.title, detail: u.model, value: { unit: u.id } }));
    },
  },

  pages: {
    async overview({ sdk }): Promise<PageData> {
      const [all, list, devices] = await Promise.all([
        views(sdk),
        agents(sdk),
        sdk.devices.list().catch(() => []),
      ]);
      const byId = new Map(list.map((a) => [a.id, a]));
      return {
        entries: [...entries.values()]
          .map((e) => ({
            ...e,
            reader: byId.get(e.agentId)?.name ?? 'a deleted device',
            view: all.find((u) => u.id === e.id) ?? null,
            problem: problemOf(e, byId.get(e.agentId)),
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        found: all.filter((u) => !entries.has(u.id)),
        readers: list
          .map((a) => ({ id: a.id, name: a.name, online: a.online, blocked: blockedOn(a) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        devices: devices
          .map((d) => ({ id: d.id, name: d.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
  },

  actions: {
    async add(_target, params, { sdk }): Promise<ActionResult> {
      const e = await entryFrom(sdk, params, null);
      if (typeof e === 'string') return fail(e);
      const id = newId(e.name, entries.keys());
      await store(sdk, { id, ...e });
      return {
        ok: true,
        message: `Added ${e.name}. The first reading comes within a minute.`,
        data: { id },
      };
    },

    async update(_target, params, { sdk }): Promise<ActionResult> {
      const old = entries.get(String(params.id ?? ''));
      if (!old) return fail('That UPS is gone.');
      const e = await entryFrom(sdk, params, old);
      if (typeof e === 'string') return fail(e);
      const moved = (['agentId', 'source', 'address', 'unit'] as const).some(
        (k) => e[k] !== old[k],
      );
      if (moved) {
        // What the old place said no longer counts.
        const k = kept.get(old.id);
        if (k) await forget(sdk, old.id, k);
        errors.delete(old.id);
      }
      await store(sdk, { id: old.id, ...e });
      return { ok: true, message: `Saved ${e.name}.` };
    },

    async remove(_target, params, { sdk }): Promise<ActionResult> {
      const e = entries.get(String(params.id ?? ''));
      if (!e) return fail('That UPS is gone.');
      entries.delete(e.id);
      errors.delete(e.id);
      await sdk.kv.delete(`${KV_ENTRY}${e.id}`);
      const k = kept.get(e.id);
      if (k) await forget(sdk, e.id, k);
      await sync(sdk);
      return { ok: true, message: `Removed ${e.name}.` };
    },
  },

  mock: {
    widgets: {
      status: (): StatusData => ({ unit: MOCK_UNIT, waiting: [] }),
      history: (): HistoryData => {
        const now = Math.round(Date.now() / 1000);
        const x = Array.from({ length: 48 }, (_, i) => now - (47 - i) * 1800);
        return {
          unit: MOCK_UNIT,
          waiting: [],
          history: {
            range: '24h',
            x,
            charge: x.map((_, i) =>
              i > 20 && i < 24 ? 100 - (i - 20) * 12 : i >= 24 && i < 30 ? 64 + (i - 24) * 6 : 100,
            ),
            load: x.map((_, i) => 22 + (i % 5)),
          },
        };
      },
    },
  },
});
