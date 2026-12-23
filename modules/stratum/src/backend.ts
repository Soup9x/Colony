import {
  defineModule,
  type AttentionItem,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import {
  connsOf,
  countsOf,
  ports,
  scopeOf,
  scopeText,
  sites,
  StratumError,
  summary,
  tokenHint,
  type Conn,
  type Counts,
  type NetDevice,
  type Port,
  type Scope,
  type Site,
  type Summary,
  type Totals,
} from './stratum.ts';

/**
 * Stratum: the network that Stratum monitors (switches, firewalls, wireless controllers), on
 * the dashboard. A widget is bound to a Stratum integration and reads its read-only API when
 * the shell refreshes it. Nothing on the network can be changed from here: Stratum's tokens
 * can't write.
 *
 * Stratum's tokens each read one organization, so an integration may hold several. A widget
 * shows every organization they read, or the one its options name. The organizations found
 * are kept in kv (`orgs:<integration id>`) for the widget settings' Organization lookup,
 * which has no integration of its own to ask.
 */

interface Shown {
  /** The organizations shown, sorted. */
  organizations: string[];
  /** Tokens that failed while others worked: "Token …a1b2: <why>". */
  warnings: string[];
  /** The organization the widget's options pick (as Stratum spells it), or null for all. */
  picked: string | null;
}

export interface NetworkData extends Shown {
  site: string | null;
  counts: Counts;
  /** Devices with a problem, worst first. */
  problems: NetDevice[];
}

export interface DevicesData extends Shown {
  site: string | null;
  counts: Counts;
  devices: NetDevice[];
}

export interface SitesData extends Shown {
  sites: Site[];
}

export interface PortsData extends Shown {
  site: string | null;
  device: NetDevice;
  /** Null while the device doesn't answer: Stratum has no ports for it then. */
  ports: Port[] | null;
  /** No device is chosen in the settings, so this is the one with the most ports. */
  automatic: boolean;
}

/** One wireless controller. */
export interface Controller {
  id: string;
  organization: string;
  site: string;
  name: string;
  problem: NetDevice['problem'];
  reason: string | null;
  lastOk: string | null;
  clients: number | null;
  joined: number | null;
  total: number | null;
}

export interface WirelessData extends Shown {
  site: string | null;
  /** Over the controllers that report them; null when none does. */
  clients: number | null;
  accessPoints: { joined: number; total: number } | null;
  controllers: Controller[];
}

export interface Restart {
  id: string;
  organization: string;
  site: string;
  name: string;
  platform: string;
  bootedAt: string;
}

export interface RestartsData extends Shown {
  site: string | null;
  days: number;
  /** Until when the window runs (now), so the element and the list agree. */
  until: string;
  devices: number;
  /** Newest first. A device's last restart only: Stratum's API has no older ones. */
  restarts: Restart[];
  /** The device that has been up longest. */
  longest: Restart | null;
  /** Devices that answer but don't report their uptime. */
  silent: number;
  /** Devices Stratum can't read now, so their uptime isn't known. */
  unread: number;
}

export interface InventoryItem {
  id: string;
  organization: string;
  site: string;
  name: string;
  release: string | null;
  serial: string | null;
}

export interface InventoryModel {
  model: string;
  platform: string;
  /** Most used first; null: not reported. */
  releases: { release: string | null; count: number }[];
  items: InventoryItem[];
}

export interface InventoryData extends Shown {
  site: string | null;
  devices: number;
  models: InventoryModel[];
  /** Devices Stratum can't read now: it has no model or release for them. */
  unread: InventoryItem[];
}

const RANK: Record<NonNullable<NetDevice['problem']>, number> = {
  down: 0,
  overdue: 1,
  partial: 2,
  pending: 3,
};
const place = (a: NetDevice, b: NetDevice) =>
  a.organization.localeCompare(b.organization) ||
  a.site.localeCompare(b.site) ||
  a.name.localeCompare(b.name);
const byProblem = (a: NetDevice, b: NetDevice) =>
  (a.problem ? RANK[a.problem] : 9) - (b.problem ? RANK[b.problem] : 9) || place(a, b);
const byName = place;

/**
 * Widgets of one integration ask at about the same time: one request per token answers them
 * all for a few seconds. What a token reads changes rarely: that is kept for longer.
 */
const SHARE_MS = 10_000;
const SCOPE_MS = 5 * 60_000;
const recent = new Map<string, { at: number; answer: Promise<unknown> }>();

function shared<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [k, v] of recent)
    if (now - v.at >= (k.startsWith('scope ') ? SCOPE_MS : SHARE_MS)) recent.delete(k);
  const hit = recent.get(key);
  if (hit && now - hit.at < ttlMs) return hit.answer as Promise<T>;
  const answer = load();
  recent.set(key, { at: now, answer });
  answer.catch(() => recent.delete(key));
  return answer;
}

/** Per integration too, so two integrations never share an answer. */
const keyOf = (integration: number, c: Conn) => `${integration} ${c.base} ${c.token}`;
const scopeFor = (sdk: Sdk, integration: number, c: Conn) =>
  shared(`scope ${keyOf(integration, c)}`, SCOPE_MS, () => scopeOf(sdk, c));

const text = (options: Record<string, Json>, name: string) =>
  typeof options[name] === 'string' && (options[name] as string).trim()
    ? (options[name] as string).trim()
    : undefined;

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Source {
  conn: Conn;
  scope: Scope;
}

/**
 * The tokens of the widget's integration that read the organization it asks for (all of
 * them when it names none), and what went wrong with the others.
 */
async function sourcesFor(
  ctx: WidgetContext,
  options: Record<string, Json>,
): Promise<{ sources: Source[]; warnings: string[]; picked: string | null }> {
  const i = ctx.integration;
  if (!i) throw new StratumError('Choose a Stratum integration for this widget.');
  const conns = connsOf(i.config, i.secrets);
  const many = conns.length > 1;
  const found = await Promise.allSettled(conns.map((c) => scopeFor(ctx.sdk, i.id, c)));
  const sources: Source[] = [];
  const warnings: string[] = [];
  found.forEach((r, n) => {
    const conn = conns[n]!;
    if (r.status === 'fulfilled') sources.push({ conn, scope: r.value });
    else warnings.push(many ? `Token ${tokenHint(conn)}: ${why(r.reason)}` : why(r.reason));
  });
  if (!sources.length) throw new StratumError(warnings.join(' '));
  const organizations = [...new Set(sources.map((s) => s.scope.organization))].sort();
  await ctx.sdk.kv.set(`orgs:${i.id}`, { integration: i.name, organizations });

  const wanted = text(options, 'organization');
  if (!wanted) return { sources, warnings, picked: null };
  const chosen = sources.filter((s) => s.scope.organization.toLowerCase() === wanted.toLowerCase());
  if (!chosen.length) {
    throw new StratumError(
      `No token of ${i.name} reads organization ${wanted}. It reads ${organizations.join(', ')}.`,
    );
  }
  // The failures of tokens for other organizations don't matter here.
  return { sources: chosen, warnings: [], picked: chosen[0]!.scope.organization };
}

interface Found extends Shown {
  site: string | null;
  devices: NetDevice[];
  /** The token that reads a device. */
  connOf(d: NetDevice): Conn;
}

const idOf = (d: { organization: string; id: string }) => `${d.organization} ${d.id}`;

/** Every device the sources read, once each, from one site when the options name one. */
async function devicesFor(ctx: WidgetContext, options: Record<string, Json>): Promise<Found> {
  const { sources, warnings, picked } = await sourcesFor(ctx, options);
  const many = sources.length > 1;
  const got = await Promise.allSettled(
    sources.map((s) =>
      shared(`summary ${keyOf(ctx.integration!.id, s.conn)}`, SHARE_MS, () =>
        summary(ctx.sdk, s.conn),
      ),
    ),
  );
  const answers: { conn: Conn; summary: Summary }[] = [];
  got.forEach((r, n) => {
    if (r.status === 'fulfilled') answers.push({ conn: sources[n]!.conn, summary: r.value });
    else
      warnings.push(
        many ? `Token ${tokenHint(sources[n]!.conn)}: ${why(r.reason)}` : why(r.reason),
      );
  });
  if (!answers.length) throw new StratumError(warnings.join(' '));
  const site = text(options, 'site') ?? null;
  // Two tokens of one organization (a whole one and a site of it) see some devices twice.
  const seen = new Map<string, NetDevice>();
  const conns = new Map<string, Conn>();
  for (const a of answers)
    for (const d of a.summary.devices)
      if (!site || d.site.toLowerCase() === site.toLowerCase()) {
        seen.set(idOf(d), d);
        conns.set(idOf(d), a.conn);
      }
  return {
    organizations: [...new Set(answers.map((a) => a.summary.organization))].sort(),
    warnings,
    picked,
    site,
    devices: [...seen.values()],
    connOf: (d) => conns.get(idOf(d))!,
  };
}

const shownOf = (d: Found) => ({
  organizations: d.organizations,
  warnings: d.warnings,
  picked: d.picked,
  site: d.site,
});

/** A device the Switch ports widget can show, as it was when it last had ports. */
interface KnownSwitch {
  id: string;
  organization: string;
  site: string;
  name: string;
  ports: number;
}

/** What is in kv, to write only what changed. */
const written = new Map<number, string>();

/**
 * Keep the devices with ports in kv (`switches:<integration id>`), for the settings' Switch
 * lookup, and because Stratum has no port count for a device that doesn't answer: without
 * it, the widget would jump to another switch just when its own goes down.
 */
async function switchesOf(ctx: WidgetContext, found: Found): Promise<KnownSwitch[]> {
  const i = ctx.integration!;
  const key = `switches:${i.id}`;
  const before = (await ctx.sdk.kv.get(key)) as { switches?: KnownSwitch[] } | null | undefined;
  const all = new Map((before?.switches ?? []).map((s) => [idOf(s), s]));
  const here: KnownSwitch[] = [];
  for (const d of found.devices) {
    const count = d.ports?.total || all.get(idOf(d))?.ports || 0;
    if (!count) continue;
    const s = {
      id: d.id,
      organization: d.organization,
      site: d.site,
      name: d.name,
      ports: count,
    };
    all.set(idOf(s), s);
    here.push(s);
  }
  // Devices removed from Stratum go once everything was read without a filter or a failure.
  const whole = !found.site && !found.picked && !found.warnings.length;
  const switches = (whole ? here : [...all.values()]).slice(0, 1000);
  const next = JSON.stringify([i.name, switches]);
  if (written.get(i.id) !== next || !before) {
    await ctx.sdk.kv.set(key, { integration: i.name, switches: switches as unknown as Json });
    written.set(i.id, next);
  }
  return here;
}

/** The device the options name, or the one with the most ports. */
function chooseSwitch(found: Found, known: KnownSwitch[], wanted: string | undefined): NetDevice {
  if (!wanted) {
    const best = known.reduce<KnownSwitch | null>(
      (a, b) => (!a || b.ports > a.ports || (b.ports === a.ports && idOf(b) < idOf(a)) ? b : a),
      null,
    );
    const device = best && found.devices.find((d) => idOf(d) === idOf(best));
    if (!device) throw new StratumError('Stratum reports no device with ports here yet.');
    return device;
  }
  const w = wanted.toLowerCase();
  const hits = found.devices.filter((d) => d.name.toLowerCase() === w || d.id === wanted);
  if (hits.length === 1) return hits[0]!;
  const within = [found.picked, found.site].filter(Boolean).join(' / ');
  if (!hits.length)
    throw new StratumError(
      `Stratum has no device named ${wanted}${within ? ` in ${within}` : ''}. Pick one in the widget's settings.`,
    );
  throw new StratumError(
    `Several devices are named ${wanted} (${hits.map((d) => `${d.organization} / ${d.site}`).join(', ')}). Set the organization and site too.`,
  );
}

const DAY_MS = 86_400_000;
const itemOf = (d: NetDevice, serials: boolean): InventoryItem => ({
  id: d.id,
  organization: d.organization,
  site: d.site,
  name: d.name,
  release: d.release,
  serial: serials ? d.serial : null,
});

function wirelessOf(devices: NetDevice[]): Omit<WirelessData, keyof Shown | 'site'> {
  const controllers = devices
    .filter((d) => d.role === 'controller')
    .map((d) => ({
      id: d.id,
      organization: d.organization,
      site: d.site,
      name: d.name,
      problem: d.problem,
      reason: d.reason,
      lastOk: d.lastOk,
      clients: d.clients,
      joined: d.accessPoints?.joined ?? null,
      total: d.accessPoints?.total ?? null,
    }))
    .sort(
      (a, b) =>
        (b.clients ?? -1) - (a.clients ?? -1) ||
        a.organization.localeCompare(b.organization) ||
        a.name.localeCompare(b.name),
    );
  const counted = controllers.filter((c) => c.clients !== null);
  const aps = controllers.filter((c) => c.joined !== null && c.total !== null);
  return {
    clients: counted.length ? counted.reduce((n, c) => n + c.clients!, 0) : null,
    accessPoints: aps.length
      ? {
          joined: aps.reduce((n, c) => n + c.joined!, 0),
          total: aps.reduce((n, c) => n + Math.max(c.total!, c.joined!), 0),
        }
      : null,
    controllers,
  };
}

function restartsOf(
  devices: NetDevice[],
  days: number,
  now = Date.now(),
): Omit<RestartsData, keyof Shown | 'site'> {
  const known = devices
    .filter((d) => d.bootedAt !== null)
    .map((d) => ({
      id: d.id,
      organization: d.organization,
      site: d.site,
      name: d.name,
      platform: d.platform,
      // Stratum's clock may be a little ahead of Colony's.
      bootedAt: new Date(Math.min(now, Date.parse(d.bootedAt!))).toISOString(),
    }))
    .sort((a, b) => b.bootedAt.localeCompare(a.bootedAt) || a.name.localeCompare(b.name));
  const without = devices.filter((d) => d.bootedAt === null);
  const unread = without.filter((d) => d.status === 'error' || d.status === 'pending').length;
  return {
    days,
    until: new Date(now).toISOString(),
    devices: devices.length,
    restarts: known.filter((d) => Date.parse(d.bootedAt) >= now - days * DAY_MS),
    longest: known.at(-1) ?? null,
    silent: without.length - unread,
    unread,
  };
}

function inventoryOf(
  devices: NetDevice[],
  serials: boolean,
): Omit<InventoryData, keyof Shown | 'site'> {
  const unread: InventoryItem[] = [];
  const models = new Map<string, InventoryModel>();
  for (const d of [...devices].sort(place)) {
    const item = itemOf(d, serials);
    if (!d.model && (d.status === 'error' || d.status === 'pending')) {
      unread.push(item);
      continue;
    }
    const model = d.model ?? 'Model not reported';
    const key = `${d.platform} ${model}`;
    const m = models.get(key) ?? { model, platform: d.platform, releases: [], items: [] };
    m.items.push(item);
    const r = m.releases.find((x) => x.release === d.release);
    if (r) r.count++;
    else m.releases.push({ release: d.release, count: 1 });
    models.set(key, m);
  }
  for (const m of models.values())
    m.releases.sort(
      (a, b) =>
        b.count - a.count ||
        (b.release ?? '').localeCompare(a.release ?? '', 'en', { numeric: true }),
    );
  return {
    devices: devices.length,
    models: [...models.values()].sort(
      (a, b) => b.items.length - a.items.length || a.model.localeCompare(b.model),
    ),
    unread,
  };
}

const TROUBLE = {
  down: "doesn't answer Stratum",
  overdue: "hasn't been read by Stratum lately",
  partial: 'could only be read in part',
} as const;

/** For "Needs attention": every device Stratum has a problem with, once. */
async function attentionOf(sdk: Sdk, i: WidgetIntegration): Promise<AttentionItem[]> {
  const got = await Promise.allSettled(
    connsOf(i.config, i.secrets).map((c) =>
      shared(`summary ${keyOf(i.id, c)}`, SHARE_MS, () => summary(sdk, c)),
    ),
  );
  // A token that fails while others work makes the integration degraded, which is listed.
  const ok = got.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw (got[0] as PromiseRejectedResult).reason;
  const seen = new Map(ok.flatMap((s) => s.devices).map((d) => [idOf(d), d]));
  const url = typeof i.config.url === 'string' ? i.config.url : '';
  return [...seen.values()].flatMap((d) => {
    if (!d.problem || d.problem === 'pending') return [];
    return [
      {
        key: `${i.id}:${idOf(d)}`,
        title: `${d.name} ${TROUBLE[d.problem]}`,
        detail: [`${d.organization} / ${d.site}`, d.reason].filter(Boolean).join(' · '),
        severity: d.problem === 'down' ? ('critical' as const) : ('warning' as const),
        ...(d.problem !== 'partial' && d.lastOk ? { since: d.lastOk } : {}),
        ...(url ? { href: url } : {}),
      },
    ];
  });
}

export default defineModule({
  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    return (await Promise.all(up.map((i) => attentionOf(sdk, i)))).flat();
  },

  integrations: {
    stratum: {
      async test(config, secrets, { sdk }): Promise<Status> {
        let conns: Conn[];
        try {
          conns = connsOf(config, secrets);
        } catch (err) {
          return { state: 'down', reason: why(err) };
        }
        const many = conns.length > 1;
        const lines = await Promise.all(
          conns.map(async (c) => {
            try {
              const scope = await scopeOf(sdk, c);
              const s = await summary(sdk, c);
              const n = s.devices.length;
              return {
                ok: true,
                text: `${many ? `${tokenHint(c)} reads` : 'Reads'} ${scopeText(scope)}: ${n} device${n === 1 ? '' : 's'}`,
              };
            } catch (err) {
              return { ok: false, text: `${many ? `${tokenHint(c)}: ` : ''}${why(err)}` };
            }
          }),
        );
        const ok = lines.filter((l) => l.ok).length;
        return {
          state: ok === lines.length ? 'up' : ok ? 'degraded' : 'down',
          reason:
            lines.map((l) => l.text).join('. ') + (lines.at(-1)!.text.endsWith('.') ? '' : '.'),
        };
      },
    },
  },

  lookups: {
    /** The organizations the integrations' tokens read, as widgets last found them. */
    async organizations(query, { sdk }) {
      const q = query.trim().toLowerCase();
      const out = new Map<string, string[]>();
      for (const { value } of await sdk.kv.list('orgs:')) {
        const v = value as { integration?: string; organizations?: string[] };
        for (const org of v.organizations ?? []) {
          if (q && !org.toLowerCase().includes(q)) continue;
          out.set(org, [...(out.get(org) ?? []), v.integration ?? 'Stratum']);
        }
      }
      return [...out]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([org, via]) => ({
          label: org,
          detail: via.join(', '),
          value: { organization: org },
        }));
    },

    /** Devices with ports, by name, site or organization, as widgets last found them. */
    async switches(query, { sdk }) {
      const q = query.trim().toLowerCase();
      const out = new Map<string, KnownSwitch>();
      for (const { value } of await sdk.kv.list('switches:'))
        for (const s of (value as { switches?: KnownSwitch[] }).switches ?? [])
          if ([s.name, s.site, s.organization].some((x) => x.toLowerCase().includes(q)))
            out.set(idOf(s), s);
      return [...out.values()]
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
        .slice(0, 20)
        .map((s) => ({
          label: s.name,
          detail: `${s.organization} / ${s.site}, ${s.ports} ports`,
          value: { device: s.name, organization: s.organization, site: s.site },
        }));
    },
  },

  widgets: {
    async network(options, ctx): Promise<NetworkData> {
      const d = await devicesFor(ctx, options);
      return {
        organizations: d.organizations,
        warnings: d.warnings,
        picked: d.picked,
        site: d.site,
        counts: countsOf(d.devices),
        problems: d.devices.filter((x) => x.problem).sort(byProblem),
      };
    },

    async devices(options, ctx): Promise<DevicesData> {
      const d = await devicesFor(ctx, options);
      return {
        organizations: d.organizations,
        warnings: d.warnings,
        picked: d.picked,
        site: d.site,
        counts: countsOf(d.devices),
        devices: d.devices.sort(options.problemsFirst === false ? byName : byProblem),
      };
    },

    async ports(options, ctx): Promise<PortsData> {
      const d = await devicesFor(ctx, options);
      const wanted = text(options, 'device');
      const device = chooseSwitch(d, await switchesOf(ctx, d), wanted);
      const conn = d.connOf(device);
      // A device that failed its last poll has no ports in Stratum until it answers again.
      const list = device.ports
        ? await shared(`ports ${keyOf(ctx.integration!.id, conn)} ${device.id}`, SHARE_MS, () =>
            ports(ctx.sdk, conn, device.id),
          )
        : null;
      return { ...shownOf(d), device, ports: list, automatic: !wanted };
    },

    async wireless(options, ctx): Promise<WirelessData> {
      const d = await devicesFor(ctx, options);
      return { ...shownOf(d), ...wirelessOf(d.devices) };
    },

    async restarts(options, ctx): Promise<RestartsData> {
      const d = await devicesFor(ctx, options);
      return { ...shownOf(d), ...restartsOf(d.devices, daysOf(options)) };
    },

    async inventory(options, ctx): Promise<InventoryData> {
      const d = await devicesFor(ctx, options);
      return { ...shownOf(d), ...inventoryOf(d.devices, options.serials !== false) };
    },

    async sites(options, ctx): Promise<SitesData> {
      const { sources, warnings, picked } = await sourcesFor(ctx, options);
      const many = sources.length > 1;
      const got = await Promise.allSettled(
        sources.map((s) =>
          shared(`sites ${keyOf(ctx.integration!.id, s.conn)}`, SHARE_MS, () =>
            sites(ctx.sdk, s.conn),
          ),
        ),
      );
      const all = new Map<string, Site>();
      const organizations = new Set<string>();
      got.forEach((r, n) => {
        if (r.status === 'rejected') {
          warnings.push(
            many ? `Token ${tokenHint(sources[n]!.conn)}: ${why(r.reason)}` : why(r.reason),
          );
          return;
        }
        organizations.add(r.value.organization);
        // A site token lists only its own site; the organization's token lists them all.
        for (const site of r.value.sites) {
          const key = `${site.organization} ${site.name}`;
          const scope = sources[n]!.scope;
          if (scope.site && scope.site !== site.name) continue;
          all.set(key, site);
        }
      });
      if (!organizations.size) throw new StratumError(warnings.join(' '));
      return {
        organizations: [...organizations].sort(),
        warnings,
        picked,
        sites: [...all.values()].sort(
          (a, b) => a.organization.localeCompare(b.organization) || a.name.localeCompare(b.name),
        ),
      };
    },
  },

  mock: {
    widgets: {
      ports: () => ({
        ...MOCK_SHOWN,
        device: mockDevices()[0]!,
        ports: mockPorts(),
        automatic: true,
      }),
      wireless: () => ({ ...MOCK_SHOWN, ...wirelessOf(mockDevices()) }),
      restarts: (options) => ({ ...MOCK_SHOWN, ...restartsOf(mockDevices(), daysOf(options)) }),
      inventory: (options) => ({
        ...MOCK_SHOWN,
        ...inventoryOf(mockDevices(), options.serials !== false),
      }),
      network: () => {
        const d = mockDevices();
        return {
          organizations: ['home', 'lab'],
          warnings: [],
          picked: null,
          site: null,
          counts: countsOf(d),
          problems: d.filter((x) => x.problem).sort(byProblem),
        };
      },
      devices: () => {
        const d = mockDevices();
        return {
          ...MOCK_SHOWN,
          counts: countsOf(d),
          devices: d.sort(byProblem),
        };
      },
      sites: () => {
        const d = mockDevices();
        return {
          organizations: ['home', 'lab'],
          warnings: [],
          picked: null,
          sites: ['HQ', 'Lab'].map((name) => ({
            organization: name === 'HQ' ? 'home' : 'lab',
            name,
            location: name === 'HQ' ? 'Office' : null,
            totals: totalsOfList(d.filter((x) => x.site === name)),
          })),
        };
      },
    },
  },
});

/** The window of Recently restarted. */
function daysOf(options: Record<string, Json>): number {
  const n = Number(options.days);
  return [1, 7, 30].includes(n) ? n : 7;
}

const MOCK_SHOWN = { organizations: ['home', 'lab'], warnings: [], picked: null, site: null };

/** Ports of the sample switch: 48 access ports, 6 uplinks and two virtual interfaces. */
function mockPorts(): Port[] {
  const port = (name: string, state: Port['state'], over: Partial<Port> = {}): Port => ({
    name,
    state,
    detail: { up: 'connected', down: 'notconnect', off: 'disabled', fault: 'err-disabled' }[state],
    speed: state === 'up' ? '10G' : null,
    description: null,
    vlan: '10',
    virtual: false,
    ...over,
  });
  const names = ['nas-01', 'proxmox-1', 'proxmox-2', 'camera hub', 'desk', 'printer'];
  return [
    ...Array.from({ length: 48 }, (_, n) =>
      n === 16
        ? port('Eth1/17', 'fault', { description: 'lobby jack' })
        : n > 45
          ? port(`Eth1/${n + 1}`, 'off')
          : port(`Eth1/${n + 1}`, n % 5 < 3 ? 'up' : 'down', {
              description: names[n] ?? null,
              vlan: n % 2 ? '20' : '10',
            }),
    ),
    ...Array.from({ length: 6 }, (_, n) =>
      port(`Eth1/${n + 49}`, n < 2 ? 'up' : 'down', {
        speed: n < 2 ? '100G' : null,
        description: n < 2 ? `uplink ${n + 1}` : null,
        vlan: 'trunk',
      }),
    ),
    port('Po1', 'up', { speed: '200G', description: 'uplinks', vlan: 'trunk', virtual: true }),
    port('Vlan10', 'up', { speed: null, description: 'servers', virtual: true }),
  ];
}

function totalsOfList(d: NetDevice[]): Totals {
  const n = (s: NetDevice['status']) => d.filter((x) => x.status === s).length;
  return {
    devices: d.length,
    online: n('online'),
    partial: n('partial'),
    error: n('error'),
    pending: n('pending'),
    stale: d.filter((x) => x.stale).length,
  };
}

/** Sample devices for mock mode (module development and screenshots). */
function mockDevices(): NetDevice[] {
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const base = {
    stale: false,
    problem: null,
    reason: null,
    lastOk: ago(0.01),
    model: null,
    release: null,
    serial: null,
    ports: null,
    accessPoints: null,
    clients: null,
  } as const;
  const list: Omit<NetDevice, 'organization'>[] = [
    {
      ...base,
      id: '1',
      name: 'core-sw1',
      site: 'HQ',
      platform: 'nxos',
      role: 'switch',
      status: 'online',
      bootedAt: ago(24 * 41),
      uptimeSec: 41 * 86400,
      model: 'N9K-C93180YC-FX',
      release: '10.3(4a)',
      serial: 'SAMPLE0001',
      ports: { total: 54, up: 31, down: 21, disabled: 2 },
    },
    {
      ...base,
      id: '2',
      name: 'edge-fw',
      site: 'HQ',
      platform: 'fortios',
      role: 'switch',
      status: 'online',
      bootedAt: ago(24 * 12),
      uptimeSec: 12 * 86400,
      model: 'FortiGate 60F',
      release: '7.4.4',
      serial: 'SAMPLE0002',
      ports: { total: 10, up: 3, down: 7, disabled: 0 },
    },
    {
      ...base,
      id: '3',
      name: 'wlc',
      site: 'HQ',
      platform: 'unifi',
      role: 'controller',
      status: 'online',
      bootedAt: ago(24 * 3),
      uptimeSec: 3 * 86400,
      accessPoints: { joined: 5, total: 6 },
      clients: 38,
    },
    {
      ...base,
      id: '4',
      name: 'lab-sw2',
      site: 'Lab',
      platform: 'iosxe',
      role: 'switch',
      status: 'error',
      problem: 'down',
      reason: 'SSH: connection timed out',
      lastOk: ago(2),
      bootedAt: null,
      uptimeSec: null,
      ports: { total: 28, up: 0, down: 26, disabled: 2 },
    },
    {
      ...base,
      id: '5',
      name: 'lab-sw1',
      site: 'Lab',
      platform: 'os10',
      role: 'switch',
      status: 'online',
      stale: true,
      problem: 'overdue',
      lastOk: ago(0.2),
      bootedAt: null,
      uptimeSec: null,
      ports: { total: 52, up: 9, down: 43, disabled: 0 },
    },
  ];
  return list.map((d) => ({ ...d, organization: d.site === 'Lab' ? 'lab' : 'home' }));
}
