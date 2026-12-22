import { defineModule, type Json, type Sdk, type Status, type WidgetContext } from '@colony/sdk';
import {
  connsOf,
  countsOf,
  scopeOf,
  scopeText,
  sites,
  StratumError,
  summary,
  tokenHint,
  type Conn,
  type Counts,
  type NetDevice,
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

/** Every device the sources read, once each, from one site when the options name one. */
async function devicesFor(
  ctx: WidgetContext,
  options: Record<string, Json>,
): Promise<Shown & { site: string | null; devices: NetDevice[] }> {
  const { sources, warnings, picked } = await sourcesFor(ctx, options);
  const many = sources.length > 1;
  const got = await Promise.allSettled(
    sources.map((s) =>
      shared(`summary ${keyOf(ctx.integration!.id, s.conn)}`, SHARE_MS, () =>
        summary(ctx.sdk, s.conn),
      ),
    ),
  );
  const answers: Summary[] = [];
  got.forEach((r, n) => {
    if (r.status === 'fulfilled') answers.push(r.value);
    else
      warnings.push(
        many ? `Token ${tokenHint(sources[n]!.conn)}: ${why(r.reason)}` : why(r.reason),
      );
  });
  if (!answers.length) throw new StratumError(warnings.join(' '));
  const site = text(options, 'site') ?? null;
  // Two tokens of one organization (a whole one and a site of it) see some devices twice.
  const seen = new Map<string, NetDevice>();
  for (const a of answers)
    for (const d of a.devices)
      if (!site || d.site.toLowerCase() === site.toLowerCase())
        seen.set(`${d.organization} ${d.id}`, d);
  return {
    organizations: [...new Set(answers.map((a) => a.organization))].sort(),
    warnings,
    picked,
    site,
    devices: [...seen.values()],
  };
}

export default defineModule({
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
          organization: 'Home',
          site: null,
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
