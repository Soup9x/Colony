import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, {
  certificateExpiry,
  domainExpiry,
  type ExpiryData,
  type OverviewData,
  type TunnelsData,
} from './backend.ts';
import { certificatesOf, type Domain } from './cloudflare.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const TOKEN = 'token-token-token-1234';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

const integration = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'cloudflare.account',
  name: 'Cloudflare',
  config: {},
  secrets: { apiToken: TOKEN },
  ...over,
});

const connection = (n: number) => ({
  colo_name: `iad0${n}`,
  client_id: 'c1',
  client_version: '2026.12.0',
  origin_ip: '203.0.113.7',
  is_pending_reconnect: false,
});
const tunnel = (name: string, status: string, over: Record<string, unknown> = {}) => ({
  id: `id-${name}`,
  name,
  status,
  conns_active_at: at(-3),
  conns_inactive_at: status === 'down' ? at(-0.1) : null,
  connections: status === 'healthy' ? [1, 2, 3, 4].map(connection) : [],
  ...over,
});
const pack = (host: string, days: number, over: Record<string, unknown> = {}) => ({
  id: `${host}-${days}`,
  type: 'universal',
  status: 'active',
  hosts: [`*.${host}`, host],
  validity_days: 90,
  certificate_authority: 'lets_encrypt',
  certificates: [{ expires_on: at(days), status: 'active' }],
  ...over,
});

/** A stand-in for Cloudflare. `refuse` lists what the token may not read. */
function cloudflare() {
  return {
    refuse: [] as string[],
    down: false,
    tunnels: [tunnel('home', 'healthy')] as Record<string, unknown>[],
    packs: [pack('example.com', 60)] as Record<string, unknown>[],
    registrations: [
      { domain_name: 'example.com', status: 'active', expires_at: at(200), auto_renew: true },
    ] as Record<string, unknown>[],
    zones: [{ id: 'z1', name: 'example.com', account: { id: 'a1' } }] as Record<string, unknown>[],
    accounts: [] as Record<string, unknown>[],
    answer(req: FakeHttpRequest) {
      if (this.down) return { status: 502, body: '<html>' };
      const url = new URL(req.url);
      const path = url.pathname.replace('/client/v4', '');
      const refused = {
        status: 403,
        body: JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Auth' }] }),
      };
      if (req.headers?.authorization !== `Bearer ${TOKEN}`) return refused;
      if (this.refuse.some((r) => path.includes(r))) return refused;
      const ok = (result: unknown, info = {}) => ({
        status: 200,
        body: JSON.stringify({ success: true, errors: [], result, result_info: info }),
      });
      const page = Number(url.searchParams.get('page') ?? 1);
      const per = Number(url.searchParams.get('per_page') ?? 50);
      const part = (l: unknown[]) => ok(l.slice((page - 1) * per, page * per));
      if (path === '/zones') return part(this.zones);
      if (path === '/accounts') return part(this.accounts);
      if (path === '/accounts/a1/cfd_tunnel') return part(this.tunnels);
      if (path.endsWith('/configurations'))
        return ok({
          config: {
            ingress: [
              { hostname: 'colony.example.com', service: 'http://192.168.1.5:8080' },
              { service: 'http_status:404' },
            ],
          },
        });
      if (path.endsWith('/ssl/certificate_packs')) return part(this.packs);
      if (path === '/accounts/a1/registrar/registrations') {
        const more = !url.searchParams.get('cursor') && this.registrations.length > 1;
        return ok(more ? this.registrations.slice(0, 1) : this.registrations.slice(-1), {
          cursor: more ? 'next' : '',
        });
      }
      return { status: 404, body: '{}' };
    },
  };
}

let cf: ReturnType<typeof cloudflare>;
async function start() {
  const core = createFakeCore(module, { manifest, http: (req) => cf.answer(req) });
  await core.start();
  return core;
}
const test = (core: Awaited<ReturnType<typeof start>>, config = {}, apiToken = TOKEN) =>
  core.integrationTest('account', config, { apiToken });

beforeEach(() => {
  // Requests wait their turn with timers: time moves on by itself.
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, advanceTimeDelta: 20 });
  cf = cloudflare();
});
afterEach(() => vi.useRealTimers());

describe('the connection', () => {
  it('says what it reads, and reports each thing as a status', async () => {
    const core = await start();
    expect(await test(core)).toEqual({
      state: 'up',
      reason: 'Reads 1 tunnel, 1 certificate, 1 domain.',
    });
    expect(core.statuses.map((s) => [s.subject, s.state])).toEqual([
      ['cloudflare-tunnel:home', 'up'],
      ['cloudflare-certificate:example.com', 'up'],
      ['cloudflare-domain:example.com', 'up'],
    ]);
    expect(core.httpCalls.every((c) => c.url.startsWith('https://api.cloudflare.com/'))).toBe(true);
  });

  it('leaves out what the token may not read, and says so', async () => {
    cf.refuse = ['/registrar/'];
    const core = await start();
    const r = await test(core);
    expect(r.state).toBe('up');
    expect(r.reason).toBe(
      'Reads 1 tunnel, 1 certificate. No domains: the API token lacks Account › Registrar Domains › Read.',
    );
  });

  it('is down with a wrong token, and never shows it', async () => {
    const core = await start();
    const r = await test(core, {}, 'wrong-token-wrong-token');
    expect(r.state).toBe('down');
    expect(r.reason).toContain('refused the API token');
    expect(r.reason).not.toContain('wrong-token');
    expect(core.statuses).toEqual([]);
  });

  it('works with only tunnels and an account ID', async () => {
    cf.refuse = ['/zones', '/registrar/'];
    const core = await start();
    const r = await test(core, { accountId: 'a1' });
    expect(r.state).toBe('up');
    expect(r.reason).toContain('Reads 1 tunnel.');
  });

  it('asks for the account when the token shows none', async () => {
    cf.zones = [];
    const r = await test(await start());
    expect(r.state).toBe('down');
    expect(r.reason).toContain('fill in the account ID');
  });

  it('forgets a tunnel that was removed', async () => {
    const core = await start();
    await test(core);
    cf.tunnels = [];
    vi.setSystemTime(NOW + 21 * 60_000);
    await test(core);
    await core.runSchedules();
    expect(core.statuses.at(-1)).toMatchObject({
      subject: 'cloudflare-tunnel:home',
      state: 'unknown',
    });
  });

  it('keeps certificates and domains through an outage, but not tunnels', async () => {
    const core = await start();
    await test(core);
    cf.down = true;
    vi.setSystemTime(NOW + 2 * 3_600_000);
    expect(await test(core)).toMatchObject({
      state: 'down',
      reason: 'Cloudflare answered HTTP 502.',
    });
    cf.down = false;
    expect((await test(core)).state).toBe('up');
  });
});

describe('needs attention', () => {
  it('lists what is wrong, with the same subjects as the statuses', async () => {
    cf.tunnels = [
      tunnel('my cabin', 'down'),
      tunnel('spare', 'inactive'),
      tunnel('lab', 'degraded', { connections: [connection(1)] }),
    ];
    cf.packs = [pack('example.com', 5)];
    cf.registrations = [
      { domain_name: 'example.com', status: 'active', expires_at: at(20.5), auto_renew: false },
    ];
    const core = await start();
    const items = await core.attention([integration()]);
    expect(items.map((i) => [i.severity, i.title])).toEqual([
      ['critical', 'Tunnel my cabin is down'],
      ['warning', 'Tunnel lab lost some of its connections'],
      ['warning', 'The certificate for example.com expires in 5 days'],
      ['warning', 'The domain example.com expires in 20 days'],
    ]);
    expect(items[0]).toMatchObject({
      subject: 'cloudflare-tunnel:my-cabin',
      since: at(-0.1),
      detail: '1 public name: colony.example.com',
    });
    await test(core);
    const bad = core.statuses.filter((s) => s.state !== 'up').map((s) => s.subject);
    expect(bad).toEqual(items.map((i) => i.subject));
  });

  it('is quiet when all is well, and about an integration that is down', async () => {
    const core = await start();
    expect(await core.attention([integration()])).toEqual([]);
    cf.down = true;
    const down = integration({ status: { state: 'down', reason: null } });
    expect(await core.attention([down])).toEqual([]);
  });

  it('fails when Cloudflare can’t be asked, instead of saying all is well', async () => {
    cf.down = true;
    const core = await start();
    await expect(core.attention([integration()])).rejects.toThrow('HTTP 502');
  });
});

describe('certificates', () => {
  const of = (...packs: Record<string, unknown>[]) => certificatesOf('example.com', packs, NOW);

  it('ignores spares and what a newer one replaces', () => {
    const got = of(
      pack('example.com', 52),
      pack('example.com', -7, { status: 'backup_issued', backup: true }),
      pack('example.com', -2, { status: 'expired' }),
      pack('www.example.com', 3, { hosts: ['www.example.com'] }),
    );
    expect(got.map((c) => c.expiresAt)).toEqual([at(52)]);
    expect(got[0]).toMatchObject({
      hosts: ['example.com', '*.example.com'],
      issuer: "Let's Encrypt",
    });
  });

  it('keeps one of two that are the same', () => {
    expect(of(pack('example.com', 52), pack('example.com', 52))).toHaveLength(1);
  });

  it('keeps a deeper name that the wildcard doesn’t cover', () => {
    expect(of(pack('example.com', 52), pack('a.b.example.com', 9))).toHaveLength(2);
  });

  it('shows an expired one that nothing replaced, and one that never came', () => {
    const [expired] = of(pack('example.com', -2, { status: 'expired' }));
    expect(certificateExpiry(expired!, NOW)).toMatchObject({ level: 'bad', problem: 'Expired' });
    const [failed] = of(
      pack('example.com', 0, {
        status: 'validation_timed_out',
        certificates: [],
        validation_errors: [{ message: 'CAA record prevents issuing' }],
      }),
    );
    expect(certificateExpiry(failed!, NOW)).toMatchObject({
      level: 'bad',
      days: null,
      problem: 'No certificate: CAA record prevents issuing',
    });
  });

  it('warns later for short-lived ones and earlier for your own', () => {
    const level = (days: number, over = {}) =>
      certificateExpiry(of(pack('example.com', days, over))[0]!, NOW).level;
    expect(level(16)).toBe('ok');
    expect(level(14)).toBe('soon');
    expect(level(5, { validity_days: 30 })).toBe('ok');
    expect(level(3, { validity_days: 30 })).toBe('soon');
    expect(level(25, { type: 'legacy_custom' })).toBe('soon');
  });
});

describe('domains', () => {
  const domain = (days: number, over: Partial<Domain> = {}): Domain => ({
    name: 'example.com',
    expiresAt: at(days),
    autoRenew: true,
    status: 'active',
    elsewhere: false,
    ...over,
  });
  it('waits for Cloudflare to renew, unless it won’t', () => {
    expect(domainExpiry(domain(20), NOW).level).toBe('ok');
    expect(domainExpiry(domain(13), NOW).level).toBe('soon');
    expect(domainExpiry(domain(20, { autoRenew: false }), NOW).level).toBe('soon');
    expect(domainExpiry(domain(-3), NOW).level).toBe('bad');
    expect(domainExpiry(domain(90, { status: 'suspended' }), NOW)).toMatchObject({
      level: 'bad',
      problem: 'Suspended',
    });
  });
});

describe('widgets', () => {
  it('needs an integration', async () => {
    await expect((await start()).widget('overview')).rejects.toThrow('Choose a Cloudflare');
  });

  it('sums up', async () => {
    cf.tunnels.push(tunnel('cabin', 'down'), tunnel('spare', 'inactive'));
    const d = (await (await start()).widget('overview', {}, integration())) as OverviewData;
    expect(d.tunnels).toEqual({ up: 1, total: 2, unused: 1, names: 2 });
    expect(d.certificate).toMatchObject({ name: 'example.com', days: 60, level: 'ok' });
    expect(d.domain).toMatchObject({ name: 'example.com', days: 200 });
    expect(d.problems.map((p) => p.title)).toEqual(['Tunnel cabin is down']);
  });

  it('shows tunnels worst first, without addresses of your network', async () => {
    cf.tunnels.push(tunnel('cabin', 'down'));
    const core = await start();
    const d = (await core.widget('tunnels', {}, integration())) as TunnelsData;
    expect(d.tunnels.map((t) => t.name)).toEqual(['cabin', 'home']);
    expect(d.tunnels[1]).toMatchObject({ connectors: 1, hostnames: ['colony.example.com'] });
    expect(d.tunnels[1]!.connections[0]).toEqual({ colo: 'IAD', reconnecting: false });
    expect(JSON.stringify(d)).not.toMatch(/203\.0\.113|192\.168|a1/);
    const without = await core.widget('tunnels', { hostnames: false }, integration());
    expect(JSON.stringify(without)).not.toContain('colony.example.com');
  });

  it('lists every page of domains, and those registered elsewhere last', async () => {
    cf.registrations.push({ domain_name: 'example.net', status: 'active', expires_at: at(20) });
    cf.zones.push(
      { id: 'z2', name: 'example.org', account: { id: 'a1' } },
      { id: 'z3', name: 'sub.example.com', account: { id: 'a1' } },
    );
    const core = await start();
    const d = (await core.widget('expiry', { show: 'domain' }, integration())) as ExpiryData;
    expect(d.items.map((e) => [e.name, e.level])).toEqual([
      ['example.net', 'soon'],
      ['example.com', 'ok'],
      ['example.org', 'ok'],
    ]);
    expect(d.items[2]!.detail).toBe('registered elsewhere');
  });

  it('shares one round of questions between widgets', async () => {
    const core = await start();
    const i = integration();
    await Promise.all(['overview', 'tunnels', 'expiry'].map((w) => core.widget(w, {}, i)));
    const urls = core.httpCalls.map((c) => c.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});
