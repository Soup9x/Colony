import {
  defineModule,
  type AttentionItem,
  type Sdk,
  type Status,
  type WidgetContext,
} from '@colony/sdk';
import {
  CloudflareError,
  connOf,
  forget,
  readAll,
  type Certificate,
  type Domain,
  type Everything,
  type Tunnel,
} from './cloudflare.ts';

/**
 * Cloudflare: tunnels, certificates and domains of one account. Boards ask when they refresh.
 * Colony's own check of the integration, every five minutes, also reports each tunnel,
 * certificate and domain as a status, so alert rules work with no board open.
 */

/** `soon`: it still works, but someone should look. `bad`: it doesn't work. */
export type Level = 'ok' | 'soon' | 'bad';

export interface Expiry {
  kind: 'certificate' | 'domain';
  name: string;
  /** What else it covers, who issued it, how it's renewed. */
  detail: string;
  expiresAt: string | null;
  /** Whole days left; negative once expired. Null when the date isn't known. */
  days: number | null;
  /** Share of its time that is left, 0 to 1: a certificate's validity, or a domain's year. */
  left: number;
  level: Level;
  /** What is wrong, when something is. */
  problem: string | null;
}

interface Finding {
  subject: string;
  level: Level;
  /** Makes sense on its own: "Tunnel home is down". */
  title: string;
  detail: string;
  since: string | null;
  href: string;
}

export interface OverviewData {
  /** Null when the token may not read them. */
  tunnels: { up: number; total: number; unused: number; names: number } | null;
  certificate: Expiry | null;
  domain: Expiry | null;
  problems: Pick<Finding, 'level' | 'title' | 'detail' | 'href'>[];
  notes: string[];
}

export interface TunnelsData {
  tunnels: Omit<Tunnel, 'id' | 'accountId'>[];
  showNames: boolean;
  notes: string[];
}

export interface ExpiryData {
  items: Expiry[];
  notes: string[];
}

const DAY = 86_400_000;
/** Days before the end at which a date that nobody renews by itself is worth a warning. */
const WARN_DAYS = 30;
/** Cloudflare renews domains 30 days ahead and tries again a few times. */
const RENEWAL_LATE_DAYS = 14;

/** The dashboard's own way of linking: it asks which account or domain when there are several. */
const DASH = 'https://dash.cloudflare.com/?to=/:account';
const LINKS = {
  tunnel: `${DASH}/tunnels`,
  certificate: `${DASH}/:zone/ssl-tls/edge-certificates`,
  domain: `${DASH}/registrar/domains`,
};

const daysLeft = (at: string, now: number) => Math.floor((Date.parse(at) - now) / DAY);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const inDays = (d: number) => (d <= 0 ? 'today' : `in ${plural(d, 'day')}`);

/**
 * Cloudflare starts renewing 30 days ahead, 7 for a certificate of a month and 3 for one of two
 * weeks. Half of that gone without a new one means it isn't working out.
 */
const lateAt = (lifetimeDays: number) => (lifetimeDays > 31 ? 15 : lifetimeDays > 14 ? 3.5 : 1.5);

export function certificateExpiry(c: Certificate, now = Date.now()): Expiry {
  const [name = c.zone, ...more] = c.hosts;
  const base = {
    kind: 'certificate' as const,
    name,
    detail: [
      more.length === 1 ? `and ${more[0]}` : more.length ? `and ${more.length} more` : null,
      c.issuer,
      c.managed ? null : 'your own certificate',
    ]
      .filter(Boolean)
      .join(' · '),
    expiresAt: c.expiresAt,
  };
  if (!c.expiresAt)
    return { ...base, days: null, left: 0, level: 'bad', problem: `No certificate: ${c.error}` };
  const ms = Date.parse(c.expiresAt) - now;
  const days = daysLeft(c.expiresAt, now);
  const left = Math.min(1, Math.max(0, ms / (c.lifetimeDays * DAY)));
  if (ms <= 0) return { ...base, days, left, level: 'bad', problem: 'Expired' };
  const late = ms < (c.managed ? lateAt(c.lifetimeDays) : WARN_DAYS) * DAY;
  const problem = c.error
    ? `Renewal failed: ${c.error}`
    : late
      ? c.managed
        ? 'Cloudflare should have renewed it by now'
        : 'Upload a new one'
      : null;
  return { ...base, days, left, level: problem ? 'soon' : 'ok', problem };
}

const LOST: Record<string, string> = {
  expired: 'Expired',
  suspended: 'Suspended',
  redemption_period: 'Expired; it can still be restored',
  pending_delete: 'About to be released to others',
};

export function domainExpiry(d: Domain, now = Date.now()): Expiry {
  const base = {
    kind: 'domain' as const,
    name: d.name,
    detail: d.elsewhere
      ? 'registered elsewhere'
      : d.autoRenew
        ? 'renews automatically'
        : 'does not renew by itself',
    expiresAt: d.expiresAt,
  };
  const lost = LOST[d.status] ?? null;
  if (!d.expiresAt)
    return { ...base, days: null, left: 0, level: lost ? 'bad' : 'ok', problem: lost };
  const ms = Date.parse(d.expiresAt) - now;
  const days = daysLeft(d.expiresAt, now);
  const left = Math.min(1, Math.max(0, ms / (365 * DAY)));
  if (lost || ms <= 0) return { ...base, days, left, level: 'bad', problem: lost ?? 'Expired' };
  const problem =
    ms < (d.autoRenew ? RENEWAL_LATE_DAYS : WARN_DAYS) * DAY
      ? d.autoRenew
        ? 'Not renewed yet; check the payment method'
        : 'Renew it, or turn on auto-renew'
      : null;
  return { ...base, days, left, level: problem ? 'soon' : 'ok', problem };
}

/** Soonest first; without a date last, unless something is wrong. */
const byEnd = (a: Expiry, b: Expiry) => {
  const at = (e: Expiry) => (e.expiresAt ? Date.parse(e.expiresAt) : e.level === 'bad' ? 0 : 9e15);
  return at(a) - at(b) || a.name.localeCompare(b.name);
};
const certificatesIn = (all: Everything) =>
  all.certificates.items.map((c) => certificateExpiry(c)).sort(byEnd);
const domainsIn = (all: Everything) => all.domains.items.map((d) => domainExpiry(d)).sort(byEnd);

const names = (t: Pick<Tunnel, 'hostnames'>) => t.hostnames?.length ?? 0;

/** Everything watched, good or bad: one per tunnel, certificate and domain. */
function findingsOf(all: Everything): Finding[] {
  // A subject shows up in alerts as it is, so it holds the name; it can't have spaces.
  const subject = (kind: string, name: string) =>
    `cloudflare-${kind}:${name.replace(/\s+/g, '-').slice(0, 150)}`;
  const tunnels = all.tunnels.items
    .filter((t) => t.status !== 'inactive' && t.status !== 'unknown')
    .map((t): Finding => {
      const n = names(t);
      return {
        subject: subject('tunnel', t.name),
        level: t.status === 'down' ? 'bad' : t.status === 'degraded' ? 'soon' : 'ok',
        title:
          t.status === 'down'
            ? `Tunnel ${t.name} is down`
            : t.status === 'degraded'
              ? `Tunnel ${t.name} lost some of its connections`
              : `Tunnel ${t.name} is up`,
        detail: n
          ? `${plural(n, 'public name')}: ${t.hostnames!.slice(0, 3).join(', ')}${n > 3 ? '…' : ''}`
          : '',
        since: t.status === 'down' ? t.since : null,
        href: LINKS.tunnel,
      };
    });
  const expiries = [...certificatesIn(all), ...domainsIn(all)]
    .filter((e) => e.expiresAt || e.level !== 'ok')
    .map((e): Finding => {
      const what =
        e.kind === 'certificate' ? `The certificate for ${e.name}` : `The domain ${e.name}`;
      const title =
        e.days === null
          ? `${what} has a problem`
          : e.level === 'bad' && e.days >= 0
            ? `${what} has been lost`
            : e.days < 0
              ? `${what} has expired`
              : `${what} expires ${inDays(e.days)}`;
      return {
        subject: subject(e.kind, e.name),
        level: e.level,
        title,
        detail: e.problem && e.problem !== 'Expired' ? e.problem : '',
        since: null,
        href: LINKS[e.kind],
      };
    });
  // Two certificates can start with the same name: the worse one speaks for both.
  const worst = new Map<string, Finding>();
  for (const f of [...tunnels, ...expiries]) {
    const other = worst.get(f.subject);
    if (!other || RANK[f.level] < RANK[other.level]) worst.set(f.subject, f);
  }
  return [...worst.values()];
}

const RANK: Record<Level, number> = { bad: 0, soon: 1, ok: 2 };
const problemsOf = (all: Everything) =>
  findingsOf(all)
    .filter((f) => f.level !== 'ok')
    .sort((a, b) => RANK[a.level] - RANK[b.level]);

// ── Statuses ───────────────────────────────────────────────────────────────────────────────

/** Subjects reported, and when last. One not seen for a while was removed: nobody watches it. */
const seen = new Map<string, number>();
const GONE_MS = 20 * 60_000;

async function report(sdk: Sdk, all: Everything) {
  const before = seen.size;
  for (const f of findingsOf(all)) {
    await sdk.status.set({
      subject: f.subject,
      state: f.level === 'ok' ? 'up' : f.level === 'soon' ? 'degraded' : 'down',
      ...(f.level === 'ok'
        ? {}
        : { reason: `${f.title}${f.detail ? `. ${f.detail}` : ''}`.slice(0, 500) }),
    });
    seen.set(f.subject, Date.now());
  }
  if (seen.size !== before) await sdk.kv.set('subjects', [...seen.keys()]);
}

async function sweep(sdk: Sdk) {
  const gone = [...seen].filter(([, at]) => Date.now() - at > GONE_MS).map(([s]) => s);
  if (!gone.length) return;
  for (const subject of gone) {
    await sdk.status.set({ subject, state: 'unknown' });
    seen.delete(subject);
  }
  await sdk.kv.set('subjects', [...seen.keys()]);
}

// ── Widgets ────────────────────────────────────────────────────────────────────────────────

async function boundTo(ctx: WidgetContext): Promise<Everything> {
  const i = ctx.integration;
  if (!i) throw new CloudflareError('Choose a Cloudflare integration for this widget.');
  return readAll(ctx.sdk, connOf(i.config, i.secrets));
}

const notesOf = (...parts: { missing: string | null }[]) => [
  ...new Set(parts.map((p) => p.missing).filter((m) => m !== null)),
];

function overviewOf(all: Everything): OverviewData {
  const used = all.tunnels.items.filter((t) => t.status !== 'inactive');
  return {
    tunnels:
      all.tunnels.missing && !all.tunnels.items.length
        ? null
        : {
            up: used.filter((t) => t.status === 'healthy' || t.status === 'degraded').length,
            total: used.length,
            unused: all.tunnels.items.length - used.length,
            names: used.reduce((n, t) => n + names(t), 0),
          },
    certificate: certificatesIn(all)[0] ?? null,
    domain: domainsIn(all).find((d) => d.expiresAt || d.level !== 'ok') ?? null,
    problems: problemsOf(all).map(({ level, title, detail, href }) => ({
      level,
      title,
      detail,
      href,
    })),
    notes: notesOf(all.tunnels, all.certificates, all.domains),
  };
}

const ORDER: Tunnel['status'][] = ['down', 'degraded', 'unknown', 'healthy', 'inactive'];

function tunnelsOf(all: Everything, options: Record<string, unknown>): TunnelsData {
  const showNames = options.hostnames !== false;
  return {
    tunnels: all.tunnels.items
      .filter((t) => options.unused !== false || t.status !== 'inactive')
      .sort(
        (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name),
      )
      // Left out of the data too: visitors of a public board get this as it is.
      .map(({ id: _id, accountId: _account, ...t }) => (showNames ? t : { ...t, hostnames: null })),
    showNames,
    notes: notesOf(all.tunnels),
  };
}

function expiryOf(all: Everything, options: Record<string, unknown>): ExpiryData {
  const show = options.show;
  const certificates = show !== 'domain';
  const domains = show !== 'certificate';
  return {
    items: [...(certificates ? certificatesIn(all) : []), ...(domains ? domainsIn(all) : [])].sort(
      byEnd,
    ),
    notes: notesOf(...(certificates ? [all.certificates] : []), ...(domains ? [all.domains] : [])),
  };
}

export default defineModule({
  async onEnable(sdk) {
    forget();
    seen.clear();
    for (const s of (await sdk.kv.get<string[]>('subjects')) ?? []) seen.set(s, Date.now());
    sdk.schedule.every('5m', () => sweep(sdk), { name: 'Forget what was removed' });
  },
  onDisable: forget,

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    const all = await Promise.all(
      up.map(async (i) => problemsOf(await readAll(sdk, connOf(i.config, i.secrets)))),
    );
    return all.flat().map((f): AttentionItem => ({
      key: f.subject,
      subject: f.subject,
      title: f.title,
      severity: f.level === 'bad' ? 'critical' : 'warning',
      href: f.href,
      ...(f.detail ? { detail: f.detail } : {}),
      ...(f.since ? { since: f.since } : {}),
    }));
  },

  integrations: {
    account: {
      async test(config, secrets, { sdk }): Promise<Status> {
        let all: Everything;
        try {
          all = await readAll(sdk, connOf(config, secrets));
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
        const { tunnels, certificates, domains } = all;
        const notes = notesOf(tunnels, certificates, domains);
        if ([tunnels, certificates, domains].every((p) => p.missing && !p.items.length))
          return {
            state: 'down',
            reason: `The API token is wrong or may read nothing here. ${notes.join(' ')}`,
          };
        await report(sdk, all);
        const own = domains.items.filter((d) => !d.elsewhere).length;
        const read = [
          tunnels.missing ? null : plural(tunnels.items.length, 'tunnel'),
          certificates.items.length || !certificates.missing
            ? plural(certificates.items.length, 'certificate')
            : null,
          domains.missing ? null : plural(own, 'domain'),
        ].filter(Boolean);
        return { state: 'up', reason: [`Reads ${read.join(', ')}.`, ...notes].join(' ') };
      },
    },
  },

  widgets: {
    overview: async (_options, ctx) => overviewOf(await boundTo(ctx)),
    tunnels: async (options, ctx) => tunnelsOf(await boundTo(ctx), options),
    expiry: async (options, ctx) => expiryOf(await boundTo(ctx), options),
  },

  mock: {
    widgets: {
      overview: () => overviewOf(sample()),
      tunnels: (options) => tunnelsOf(sample(), options ?? {}),
      expiry: (options) => expiryOf(sample(), options ?? {}),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function sample(): Everything {
  const inDaysFromNow = (d: number) => new Date(Date.now() + d * DAY).toISOString();
  const tunnel = (
    name: string,
    status: Tunnel['status'],
    since: number,
    colos: string[],
    hostnames: string[],
  ): Tunnel => ({
    id: name,
    accountId: 'sample',
    name,
    status,
    since: status === 'inactive' ? null : inDaysFromNow(-since),
    connections: colos.map((colo) => ({ colo, reconnecting: false })),
    connectors: colos.length ? 1 : 0,
    versions: colos.length ? ['2026.12.0'] : [],
    hostnames,
  });
  const certificate = (zone: string, days: number, issuer: string): Certificate => ({
    zone,
    hosts: [zone, `*.${zone}`],
    issuer,
    managed: true,
    expiresAt: inDaysFromNow(days),
    lifetimeDays: 90,
    error: null,
  });
  const domain = (name: string, days: number, autoRenew = true): Domain => ({
    name,
    expiresAt: inDaysFromNow(days),
    autoRenew,
    status: 'active',
    elsewhere: false,
  });
  return {
    tunnels: {
      missing: null,
      items: [
        tunnel(
          'home',
          'healthy',
          31.2,
          ['IAD', 'IAD', 'EWR', 'EWR'],
          [
            'cloud.example.com',
            'colony.example.com',
            'photos.example.com',
            'requests.example.com',
            'status.example.com',
            'vault.example.com',
          ],
        ),
        tunnel('cabin', 'down', 0.13, [], ['cabin.example.net', 'cameras.example.net']),
        tunnel('lab', 'degraded', 4, ['ORD', 'ORD', 'MSP'], ['git.example.org']),
      ],
    },
    certificates: {
      missing: null,
      items: [
        certificate('example.com', 52.4, "Let's Encrypt"),
        certificate('example.net', 9.3, 'Google Trust Services'),
        certificate('example.org', 76.8, 'Google Trust Services'),
      ],
    },
    domains: {
      missing: null,
      items: [
        domain('example.com', 268.5),
        domain('example.net', 121.1),
        domain('example.org', 23.6, false),
      ],
    },
  };
}
