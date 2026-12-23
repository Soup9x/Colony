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
  connOf,
  readControllers,
  UnifiError,
  versionOf,
  withStats,
  type Client,
  type ClientCounts,
  type Conn,
  type Controller,
  type Device,
  type Problem,
} from './unifi.ts';
import {
  camerasIfAny,
  camerasOf,
  choose,
  consoleOnly,
  pictureOf,
  QUALITIES,
  videoOf,
  type Camera,
  type Quality,
} from './cameras.ts';

/**
 * UniFi: the network as its controllers see it. A widget is bound to one integration, which is
 * either one controller on the network or, through unifi.ui.com, all of an account's. It asks
 * when the shell refreshes it and stores nothing but the names of controllers and sites (kv
 * `names:<integration id>`), for the search boxes in the widget settings.
 */

/** What every widget says about where its content is from. */
interface Shown {
  /** Controllers shown; more than one means names are worth adding. */
  controllers: number;
  /** Site names worth showing: some controller has more than one. */
  manySites: boolean;
  /** "Garage: Not connected to UniFi's cloud." */
  warnings: string[];
  /** What the options narrow it to, or null. */
  scope: string | null;
}

export interface Counts {
  devices: number;
  up: number;
  down: number;
  attention: number;
  /** Waiting for adoption, updating and the like. */
  busy: number;
  updates: number;
}

export interface NetworkData extends Shown {
  counts: Counts;
  clients: ClientCounts;
  /** Internet traffic now, all gateways together; null without a gateway that tells. */
  internet: { downBps: number; upBps: number } | null;
  /** Worst first. */
  problems: Device[];
  /** One line per controller, when there are several. */
  list: { name: string; offline: boolean; devices: number; up: number; clients: number | null }[];
}

/** The camera widget's data: everyone who sees the board shares it, so there is no picture. */
export interface CameraData {
  camera: Camera;
  /** Of all the console's cameras, when none was chosen. */
  others: number;
}

export interface DevicesData extends Shown {
  counts: Counts;
  devices: Device[];
}

export interface ClientsData extends Shown {
  show: string;
  /** Connected clients of the kind shown; null when UniFi only gave a total of all kinds. */
  total: number | null;
  clients: Client[];
  addresses: boolean;
}

const RANK: Record<Problem, number> = { down: 0, attention: 1, waiting: 2, busy: 3 };
const KINDS: Device['kind'][] = ['gateway', 'switch', 'ap', 'other'];
const byPlace = (a: Device, b: Device) =>
  a.controller.localeCompare(b.controller) ||
  a.site.localeCompare(b.site) ||
  KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
  a.name.localeCompare(b.name, undefined, { numeric: true });
const byProblem = (a: Device, b: Device) =>
  (a.problem ? RANK[a.problem] : 9) - (b.problem ? RANK[b.problem] : 9) || byPlace(a, b);

/** Rows sent to a board; the total is shown above them. */
const MAX_CLIENT_ROWS = 300;

/** Widgets of one integration refresh together: one round of requests answers them all. */
const SHARE_MS = 25_000;
const recent = new Map<string, { at: number; answer: Promise<Controller[]> }>();

function controllersOf(sdk: Sdk, conn: Conn, name: string, fresh = false): Promise<Controller[]> {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at >= SHARE_MS) recent.delete(k);
  const key = JSON.stringify([conn, name]);
  const hit = recent.get(key);
  if (hit && !fresh) return hit.answer;
  const entry = { at: now, answer: readControllers(sdk, conn, name) };
  recent.set(key, entry);
  entry.answer.catch(() => {
    if (recent.get(key) === entry) recent.delete(key);
  });
  return entry.answer;
}

const text = (options: Record<string, Json>, name: string) => {
  const v = options[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};
const same = (a: string, b: string | null) => b === null || a.toLowerCase() === b.toLowerCase();

const sum = (list: (number | null)[]) => {
  const got = list.filter((n) => n !== null);
  return got.length ? got.reduce((a, b) => a + b, 0) : null;
};

export function countsOf(devices: Device[]): Counts {
  const n = (...p: (Problem | null)[]) => devices.filter((d) => p.includes(d.problem)).length;
  return {
    devices: devices.length,
    up: n(null),
    down: n('down'),
    attention: n('attention'),
    busy: n('waiting', 'busy'),
    updates: devices.filter((d) => d.updatable).length,
  };
}

/** The widget's controllers, narrowed to what its options name. */
async function scoped(options: Record<string, Json>, ctx: WidgetContext) {
  const i = ctx.integration;
  if (!i) throw new UnifiError('Choose a UniFi integration for this widget.');
  const conn = connOf(i.type, i.config, i.secrets);
  const all = await controllersOf(ctx.sdk, conn, i.name);
  await ctx.sdk.kv.set(`names:${i.id}`, {
    integration: i.name,
    controllers: all.map((c) => c.name),
    sites: [...new Set(all.flatMap((c) => c.sites.map((s) => s.name)))],
  });

  const controller = text(options, 'controller');
  const site = text(options, 'site');
  const chosen = all.filter((c) => same(c.name, controller));
  if (controller && !chosen.length) {
    throw new UnifiError(
      `${i.name} has no controller ${controller}. It has ${all.map((c) => c.name).join(', ') || 'none'}.`,
    );
  }
  if (!all.length) throw new UnifiError('This UniFi account has no controllers.');
  const sites = [...new Set(chosen.flatMap((c) => c.sites.map((s) => s.name)))];
  // An offline controller's sites aren't known, so then the site may well exist.
  if (site && !sites.some((s) => same(s, site)) && !chosen.some((c) => c.offline)) {
    throw new UnifiError(`There is no site ${site}. There is ${sites.join(', ') || 'none'}.`);
  }
  const controllers = chosen.map((c) => ({
    ...c,
    sites: c.sites.filter((s) => same(s.name, site)),
    devices: c.devices.filter((d) => same(d.site, site)),
    clients: c.clients.filter((x) => same(x.site, site)),
  }));
  const shown: Shown = {
    controllers: controllers.length,
    manySites: controllers.some((c) => c.sites.length > 1),
    warnings: controllers
      .filter((c) => c.warning)
      .map((c) => (all.length > 1 ? `${c.name}: ${c.warning}` : c.warning!)),
    scope: [controller, site].filter(Boolean).join(' / ') || null,
  };
  return { conn, controllers, shown };
}

const names = (kind: 'controllers' | 'sites', option: 'controller' | 'site') =>
  async function (query: string, { sdk }: { sdk: Sdk }) {
    const q = query.trim().toLowerCase();
    const out = new Map<string, string[]>();
    for (const { value } of await sdk.kv.list('names:')) {
      const v = value as { integration?: string } & Partial<Record<typeof kind, string[]>>;
      for (const name of v[kind] ?? []) {
        if (name.toLowerCase().includes(q)) {
          out.set(name, [...(out.get(name) ?? []), v.integration ?? 'UniFi']);
        }
      }
    }
    return [...out]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, 20)
      .map(([name, via]) => ({ label: name, detail: via.join(', '), value: { [option]: name } }));
  };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A recorder (UNVR) has only Protect, a gateway perhaps only Network: either one will do. */
async function testConsole(conn: Conn & { kind: 'console' }, sdk: Sdk): Promise<Status> {
  const [network, protect] = await Promise.allSettled([
    controllersOf(sdk, conn, '', true),
    camerasIfAny(sdk, conn, true),
  ]);
  const cameras = protect.status === 'fulfilled' ? protect.value : null;
  if (cameras?.length) {
    await sdk.kv.set(`cameras:${conn.base}`, { cameras: cameras.map((c) => c.name) });
  }
  if (network.status === 'rejected') {
    if (!cameras) throw network.reason;
    const found = `UniFi Protect: ${plural(cameras.length, 'camera')}.`;
    const why = network.reason as UnifiError;
    if (why.status === 404) return { state: 'up', reason: found };
    // The address, key and certificate work, so the cameras do too.
    return { state: 'degraded', reason: `${found} UniFi Network: ${why.message}` };
  }
  const [c] = network.value;
  const version = await versionOf(sdk, conn);
  return {
    state: 'up',
    reason:
      `UniFi Network${version ? ` ${version}` : ''}: ${plural(c!.sites.length, 'site')}, ${plural(c!.devices.length, 'device')}.` +
      (cameras?.length ? ` UniFi Protect: ${plural(cameras.length, 'camera')}.` : ''),
  };
}

async function test(
  type: 'console' | 'cloud',
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const conn = connOf(type, config, secrets);
    if (conn.kind === 'console') return await testConsole(conn, sdk);
    const all = await controllersOf(sdk, conn, '', true);
    if (!all.length) return { state: 'down', reason: 'This UniFi account has no controllers.' };
    const offline = all.filter((c) => c.offline).length;
    return {
      state: offline === all.length ? 'down' : offline ? 'degraded' : 'up',
      reason: all
        .map((c) => {
          const devices = c.offline ? null : plural(c.devices.length, 'device');
          return `${c.name}: ${[devices, c.warning?.replace(/\.$/, '')].filter(Boolean).join('. ')}.`;
        })
        .join(' '),
    };
  } catch (err) {
    return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
  }
}

function networkOf(controllers: Controller[], devices: Device[], shown: Shown): NetworkData {
  const sites = controllers.flatMap((c) => c.sites);
  const gateways = devices.filter((d) => d.kind === 'gateway' && d.stats);
  const down = sum(gateways.map((d) => d.stats!.downBps));
  const up = sum(gateways.map((d) => d.stats!.upBps));
  const clients = (k: keyof ClientCounts) =>
    // A part that isn't known makes the sum wrong, so then it isn't known either.
    sites.length && sites.every((s) => s.clients[k] !== null)
      ? sum(sites.map((s) => s.clients[k]))
      : null;
  return {
    ...shown,
    counts: countsOf(devices),
    clients: {
      total: sum(sites.map((s) => s.clients.total)),
      wifi: clients('wifi'),
      wired: clients('wired'),
      vpn: clients('vpn'),
      guests: clients('guests'),
    },
    internet: down === null && up === null ? null : { downBps: down ?? 0, upBps: up ?? 0 },
    problems: devices.filter((d) => d.problem).sort(byProblem),
    list:
      controllers.length > 1
        ? controllers.map((c) => ({
            name: c.name,
            offline: c.offline,
            devices: c.devices.length,
            up: c.devices.filter((d) => !d.problem).length,
            clients: sum(c.sites.map((s) => s.clients.total)),
          }))
        : [],
  };
}

function clientsOf(controllers: Controller[], options: Record<string, Json>, shown: Shown) {
  const show = text(options, 'show') ?? 'all';
  const every = controllers.flatMap((c) => c.clients);
  const clients = every.filter((c) =>
    show === 'all' ? true : show === 'guest' ? c.guest : c.type === show,
  );
  const sites = controllers.flatMap((c) => c.sites);
  const key = show === 'all' ? 'total' : show === 'guest' ? 'guests' : show;
  const known = sites.map((s) => s.clients[key as keyof ClientCounts] ?? null);
  const name = (a: Client, b: Client) => a.name.localeCompare(b.name, undefined, { numeric: true });
  clients.sort(
    options.sort === 'name'
      ? name
      : (a, b) => (b.connectedAt ?? '').localeCompare(a.connectedAt ?? '') || name(a, b),
  );
  const addresses = options.addresses !== false;
  return {
    ...shown,
    show,
    total: known.includes(null) ? null : sum(known),
    // Without the address in the data either: visitors of a public board get this too.
    clients: clients
      .slice(0, MAX_CLIENT_ROWS)
      .map((c) => (addresses ? c : { ...c, ip: null, name: c.name === c.ip ? 'Unnamed' : c.name })),
    addresses,
  } satisfies ClientsData;
}

/** For "Needs attention": devices that are offline or in trouble, and offline controllers. */
async function attentionOf(sdk: Sdk, i: WidgetIntegration): Promise<AttentionItem[]> {
  const conn = connOf(i.type, i.config, i.secrets);
  // No cameras, or a Protect that doesn't answer, doesn't hide what is wrong in the network.
  const cameras = conn.kind === 'console' ? await camerasIfAny(sdk, conn).catch(() => null) : null;
  const all = await controllersOf(sdk, conn, i.name).catch((err: unknown) => {
    // Colony shows the integration's own state; the cameras are still worth listing.
    if (cameras && err instanceof UnifiError) return [];
    throw err;
  });
  const dark = (cameras ?? []).filter((c) => c.state === 'offline');
  const items = dark.map((c): AttentionItem => ({
    key: `${i.id}:camera:${c.id}`,
    title: `Camera ${c.name} is offline`,
    ...(c.model ? { detail: c.model } : {}),
    severity: 'critical',
  }));
  const network = all.flatMap((c) => [
    ...(c.offline
      ? [
          {
            key: `${i.id}:controller:${c.name}`,
            title: `UniFi controller ${c.name} is offline`,
            ...(c.warning ? { detail: c.warning } : {}),
            severity: 'critical' as const,
          },
        ]
      : []),
    ...c.devices
      .filter((d) => d.problem === 'down' || d.problem === 'attention')
      .map((d) => ({
        key: `${i.id}:device:${d.id}`,
        title: `${d.name} ${d.problem === 'down' ? 'is offline' : 'has a problem'}`,
        detail: [
          d.state,
          d.model,
          all.length > 1 ? c.name : null,
          c.sites.length > 1 ? d.site : null,
        ]
          .filter(Boolean)
          .join(' · '),
        severity: d.problem === 'down' ? ('critical' as const) : ('warning' as const),
      })),
  ]);
  return [...items, ...network];
}

/** The console and the camera a camera widget is about. */
async function cameraOf(options: Record<string, Json>, ctx: WidgetContext) {
  const i = ctx.integration;
  if (!i) throw new UnifiError('Choose a UniFi console integration for this widget.');
  const conn = consoleOnly(connOf(i.type, i.config, i.secrets));
  const cameras = await camerasOf(ctx.sdk, conn);
  const wanted = text(options, 'camera');
  return { conn, cameras, wanted, camera: choose(cameras, wanted) };
}

export default defineModule({
  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    return (await Promise.all(up.map((i) => attentionOf(sdk, i)))).flat();
  },

  integrations: {
    console: { test: (config, secrets, { sdk }) => test('console', config, secrets, sdk) },
    cloud: { test: (config, secrets, { sdk }) => test('cloud', config, secrets, sdk) },
  },

  lookups: {
    controllers: names('controllers', 'controller'),
    sites: names('sites', 'site'),
    async cameras(query, { sdk }) {
      const q = query.trim().toLowerCase();
      const found = (await sdk.kv.list('cameras:')).flatMap(({ key, value }) =>
        ((value as { cameras?: string[] }).cameras ?? []).map((name) => ({ name, key })),
      );
      return found
        .filter(({ name }) => name.toLowerCase().includes(q))
        .slice(0, 20)
        .map(({ name, key }) => ({
          label: name,
          detail: key.replace(/^cameras:https:\/\//, ''),
          value: { camera: name },
        }));
    },
  },

  widgets: {
    async network(options, ctx): Promise<NetworkData> {
      const { conn, controllers, shown } = await scoped(options, ctx);
      const devices = controllers.flatMap((c) => c.devices);
      const gateways = await withStats(
        ctx.sdk,
        conn,
        controllers,
        devices.filter((d) => d.kind === 'gateway'),
        4_000,
      );
      return networkOf(
        controllers,
        [...gateways, ...devices.filter((d) => d.kind !== 'gateway')],
        shown,
      );
    },

    async devices(options, ctx): Promise<DevicesData> {
      const { conn, controllers, shown } = await scoped(options, ctx);
      const plain = controllers.flatMap((c) => c.devices);
      const devices = await withStats(ctx.sdk, conn, controllers, plain, 4_000);
      return {
        ...shown,
        counts: countsOf(devices),
        devices: devices.sort(options.problemsFirst === false ? byPlace : byProblem),
      };
    },

    async clients(options, ctx): Promise<ClientsData> {
      const { controllers, shown } = await scoped(options, ctx);
      return clientsOf(controllers, options, shown);
    },

    async camera(options, ctx): Promise<CameraData | { picture: string }> {
      const { conn, cameras, wanted, camera } = await cameraOf(options, ctx);
      if (ctx.params.picture) return { picture: await pictureOf(ctx.sdk, conn, camera) };
      await ctx.sdk.kv.set(`cameras:${conn.base}`, { cameras: cameras.map((c) => c.name) });
      return { camera, others: wanted ? 0 : cameras.length - 1 };
    },
  },

  videos: {
    async camera(options, ctx) {
      // A public board needs no sign-in: whoever has the address would look into the house.
      if (!ctx.actor && options.signedOut !== true) {
        throw new UnifiError('Sign in to see this camera.');
      }
      const { conn, camera } = await cameraOf(options, ctx);
      if (!camera.online) throw new UnifiError(`${camera.name} is ${camera.state}.`);
      const quality = QUALITIES.find((q) => q === options.quality) ?? 'medium';
      return videoOf(ctx.sdk, conn, camera, quality satisfies Quality);
    },
  },

  mock: {
    widgets: {
      network: () => {
        const c = mockController();
        return networkOf([c], c.devices, MOCK_SHOWN);
      },
      devices: () => {
        const { devices } = mockController();
        return { ...MOCK_SHOWN, counts: countsOf(devices), devices: devices.sort(byProblem) };
      },
      clients: (options) => clientsOf([mockController()], options ?? {}, MOCK_SHOWN),
      camera: (): CameraData => ({
        camera: {
          id: 'c1',
          name: 'Front door',
          model: 'G5 Bullet',
          online: true,
          state: 'connected',
        },
        others: 0,
      }),
    },
  },
});

const MOCK_SHOWN: Shown = { controllers: 1, manySites: false, warnings: [], scope: null };

/** Sample data for mock mode (module development and screenshots). */
function mockController(): Controller {
  const at = { controller: 'Home', site: 'Default' };
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const device = (
    name: string,
    kind: Device['kind'],
    model: string,
    firmware: string,
    stats: [days: number, cpu: number, memory: number, down: number, up: number] | null,
    over: Partial<Device> = {},
  ): Device => ({
    id: name,
    name,
    ...at,
    kind,
    model,
    firmware,
    ip: null,
    problem: null,
    state: 'online',
    updatable: false,
    stats: stats && {
      uptimeSec: stats[0] * 86400,
      cpuPct: stats[1],
      memoryPct: stats[2],
      downBps: stats[3] * 1e6,
      upBps: stats[4] * 1e6,
    },
    ...over,
  });
  const client = (
    name: string,
    type: Client['type'],
    ip: string,
    hours: number,
    guest = false,
  ): Client => ({ id: name, name, ...at, type, ip, guest, connectedAt: ago(hours) });
  const clients = [
    client('Pixel 10', 'wifi', '192.168.1.143', 0.1),
    client('Visitor phone', 'wifi', '192.168.50.12', 0.6, true),
    client('Work laptop', 'wifi', '192.168.1.120', 2),
    client('Laptop on the road', 'vpn', '192.168.2.3', 3),
    client('Living room TV', 'wifi', '192.168.1.88', 26),
    client('nas', 'wired', '192.168.1.10', 24 * 19),
    client('proxmox-1', 'wired', '192.168.1.11', 24 * 41),
    client('Printer', 'wired', '192.168.1.60', 24 * 41),
  ];
  const count = (f: (c: Client) => boolean) => clients.filter(f).length;
  return {
    name: 'Home',
    warning: null,
    offline: false,
    clients,
    stats: new Map(),
    sites: [
      {
        controller: 'Home',
        name: 'Default',
        clients: {
          total: clients.length,
          wifi: count((c) => c.type === 'wifi'),
          wired: count((c) => c.type === 'wired'),
          vpn: count((c) => c.type === 'vpn'),
          guests: count((c) => c.guest),
        },
      },
    ],
    devices: [
      device('Gateway', 'gateway', 'UDM Pro Max', '5.1.4', [41, 18, 62, 86.4, 12.1]),
      device('Rack switch', 'switch', 'USW Pro 24 PoE', '7.2.123', [41, 9, 34, 14, 88], {
        updatable: true,
      }),
      device('Office switch', 'switch', 'USW Lite 8 PoE', '7.2.123', [19, 12, 41, 3.2, 1.4]),
      device('Hallway AP', 'ap', 'U7 Pro', '8.0.62', [19, 4, 48, 22, 3.1]),
      device('Garden AP', 'ap', 'U6 Mesh', '6.7.31', null, { problem: 'down', state: 'offline' }),
      device('Attic AP', 'ap', 'U6+', '6.7.31', null, { problem: 'busy', state: 'updating' }),
    ],
  };
}
