import { defineModule, type Json, type Status, type WidgetContext } from '@colony/sdk';
import {
  connOf,
  sites,
  StratumError,
  summary,
  whoAmI,
  type NetDevice,
  type Site,
  type Summary,
  type Totals,
} from './stratum.ts';
import { countsOf, type Counts } from './stratum.ts';

/**
 * Stratum: the network that Stratum monitors (switches, firewalls, wireless controllers), on
 * the dashboard. A widget is bound to a Stratum integration and reads its read-only API when
 * the shell refreshes it. Nothing is stored and nothing on the network can be changed from
 * here: Stratum's tokens can't write.
 */

export interface NetworkData {
  organization: string;
  site: string | null;
  counts: Counts;
  /** Devices with a problem, worst first. */
  problems: NetDevice[];
}

export interface DevicesData {
  organization: string;
  site: string | null;
  counts: Counts;
  devices: NetDevice[];
}

export interface SitesData {
  organization: string;
  sites: Site[];
}

const RANK: Record<NonNullable<NetDevice['problem']>, number> = {
  down: 0,
  overdue: 1,
  partial: 2,
  pending: 3,
};
const byProblem = (a: NetDevice, b: NetDevice) =>
  (a.problem ? RANK[a.problem] : 9) - (b.problem ? RANK[b.problem] : 9) ||
  a.site.localeCompare(b.site) ||
  a.name.localeCompare(b.name);
const byName = (a: NetDevice, b: NetDevice) =>
  a.site.localeCompare(b.site) || a.name.localeCompare(b.name);

/**
 * Widgets of one integration ask at about the same time: one request answers them all for a
 * few seconds.
 */
const recent = new Map<string, { at: number; answer: Promise<Summary> }>();
const SHARE_MS = 10_000;

function summaryFor(ctx: WidgetContext, site: string | undefined): Promise<Summary> {
  const i = ctx.integration;
  if (!i) throw new StratumError('Choose a Stratum integration for this widget.');
  const conn = connOf(i.config, i.secrets);
  const key = `${i.id} ${conn.base} ${site ?? ''}`;
  const hit = recent.get(key);
  if (hit && Date.now() - hit.at < SHARE_MS) return hit.answer;
  const answer = summary(ctx.sdk, conn, site);
  recent.set(key, { at: Date.now(), answer });
  answer.catch(() => recent.delete(key));
  for (const [k, v] of recent) if (Date.now() - v.at >= SHARE_MS) recent.delete(k);
  return answer;
}

const siteOf = (options: Record<string, Json>) =>
  typeof options.site === 'string' && options.site.trim() ? options.site.trim() : undefined;

export default defineModule({
  integrations: {
    stratum: {
      async test(config, secrets, { sdk }): Promise<Status> {
        try {
          const conn = connOf(config, secrets);
          const who = await whoAmI(sdk, conn);
          const s = await summary(sdk, conn);
          return {
            state: 'up',
            reason: `${who}: ${s.totals.devices} device${s.totals.devices === 1 ? '' : 's'}.`,
          };
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  },

  widgets: {
    async network(options, ctx): Promise<NetworkData> {
      const s = await summaryFor(ctx, siteOf(options));
      return {
        organization: s.organization,
        site: s.site,
        counts: countsOf(s.devices),
        problems: s.devices.filter((d) => d.problem).sort(byProblem),
      };
    },

    async devices(options, ctx): Promise<DevicesData> {
      const s = await summaryFor(ctx, siteOf(options));
      return {
        organization: s.organization,
        site: s.site,
        counts: countsOf(s.devices),
        devices: [...s.devices].sort(options.problemsFirst === false ? byName : byProblem),
      };
    },

    async sites(_options, ctx): Promise<SitesData> {
      const i = ctx.integration;
      if (!i) throw new StratumError('Choose a Stratum integration for this widget.');
      const s = await sites(ctx.sdk, connOf(i.config, i.secrets));
      return { organization: s.organization, sites: s.sites };
    },
  },

  mock: {
    widgets: {
      network: () => {
        const d = mockDevices();
        return {
          organization: 'Home',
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
          organization: 'Home',
          sites: ['HQ', 'Lab'].map((name) => ({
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
  return [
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
}
