import type { Json, Sdk } from '@colony/sdk';
import { explain, originOf, sleep, VmsError, type Platform, type Range } from './connect.ts';
import type { Cluster, Guest, History, State } from './vms.ts';
import { all, at, escape, parse, textAt, type Node } from './xml.ts';

/**
 * VMware ESXi (and vCenter) through the vSphere Web Services API: SOAP at `/sdk`, the only API
 * a standalone host has. One request reads the wanted properties of every host, virtual machine
 * and datastore. A login gives a session cookie, which is kept and used again: a host allows few
 * sessions, and locks an account after a few wrong passwords, so a refused one is retried hourly at most.
 */

interface Conn {
  base: string;
  user: string;
  password: string;
  caCert?: string;
}

interface Ref {
  type: string;
  id: string;
}

interface Session {
  cookie: string;
  manager: string;
  /** "VMware ESXi 8.0.3". */
  product: string;
  vcenter: boolean;
  collector: string;
  perf: string | null;
  view: string;
  /** Counter ids for processor and memory use, looked up once. */
  counters?: Promise<{ cpu: string; mem: string } | null>;
  boot?: { at: number; on: Map<string, boolean> };
}

const sessions = new Map<string, { sdk: Sdk; conn: Conn; session: Promise<Session> }>();
/** Logins a host refused, which aren't tried again for a while: each try counts to a lockout. */
const refused = new Map<string, { at: number; err: Error }>();
const RETRY_LOGIN_MS = 60 * 60_000;

const HELP = {
  untrusted:
    "Colony doesn't trust the host's certificate. Edit the integration and paste it under Certificate to trust; the module's README says how to get it.",
  wrongCert:
    "The host's certificate isn't the one you gave. Paste it again under Certificate to trust.",
  name: "The host's certificate is for another name. Use the name in the certificate as the address; the module's README says how to see and change it.",
};

const ref = (r: Ref, tag = '_this') => `<${tag} type="${r.type}">${escape(r.id)}</${tag}>`;

async function call(
  sdk: Sdk,
  conn: Conn,
  cookie: string | null,
  method: string,
  args: string,
): Promise<{ body: Node; cookie: string | null }> {
  let res;
  try {
    res = await sdk.http.fetch(`${conn.base}/sdk`, {
      method: 'POST',
      headers: {
        'content-type': 'text/xml; charset=utf-8',
        soapaction: '"urn:vim25/6.0"',
        ...(cookie ? { cookie } : {}),
      },
      body: `<?xml version="1.0" encoding="UTF-8"?><Envelope xmlns="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Body><${method} xmlns="urn:vim25">${args}</${method}></Body></Envelope>`,
      timeoutMs: 8_000,
      ...(conn.caCert ? { caCert: conn.caCert } : {}),
    });
  } catch (err) {
    throw explain(err, 'ESXi', HELP, !!conn.caCert, conn.password);
  }
  const body = at(parse(res.body), 'Envelope', 'Body');
  if (!body) {
    throw new VmsError(
      res.ok || res.status === 404
        ? 'There is no ESXi host at this address.'
        : `ESXi answered HTTP ${res.status}.`,
      res.status,
    );
  }
  const fault = at(body, 'Fault');
  if (fault) throw faultOf(fault);
  const answer = at(body, `${method}Response`);
  if (!answer) throw new VmsError('There is no ESXi host at this address.');
  // "vmware_soap_session="52…"; Path=/; HttpOnly": only the pair goes back.
  const set = /vmware_soap_session=[^;,\s]+/.exec(res.headers['set-cookie'] ?? '')?.[0] ?? null;
  return { body: answer, cookie: set };
}

class Fault extends VmsError {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

const FAULTS: Record<string, string> = {
  InvalidLogin:
    'ESXi refused the user name or password. Colony tries the same ones again after an hour at the earliest, because ESXi locks an account after a few wrong tries.',
  NoPermission: 'The ESXi account may not do this.',
  RestrictedVersion:
    'The free ESXi license only lets other programs look: starting and stopping has to be done in ESXi itself.',
  ToolsUnavailable:
    'VMware Tools isn’t running in it, so it can’t be asked to shut down. Do it in ESXi or in the system itself.',
};

function faultOf(f: Node): Fault {
  // <detail><InvalidLoginFault xsi:type="InvalidLogin"/></detail>
  const kind = at(f, 'detail')?.kids[0]?.name.replace(/Fault$/, '') ?? '';
  const said = textAt(f, 'faultstring')?.slice(0, 200);
  return new Fault(kind, FAULTS[kind] ?? `ESXi says: ${said || kind || 'something went wrong'}`);
}

async function open(sdk: Sdk, conn: Conn): Promise<Session> {
  const root = { type: 'ServiceInstance', id: 'ServiceInstance' };
  const { body } = await call(sdk, conn, null, 'RetrieveServiceContent', ref(root));
  const content = at(body, 'returnval');
  const id = (name: string) => textAt(content, name);
  const [manager, collector, views, folder] = [
    id('sessionManager'),
    id('propertyCollector'),
    id('viewManager'),
    id('rootFolder'),
  ];
  if (!manager || !collector || !views || !folder) {
    throw new VmsError('There is no ESXi host at this address.');
  }
  const login = await call(
    sdk,
    conn,
    null,
    'Login',
    `${ref({ type: 'SessionManager', id: manager })}<userName>${escape(conn.user)}</userName><password>${escape(conn.password)}</password>`,
  );
  if (!login.cookie) throw new VmsError('ESXi gave no session.');
  const view = await call(
    sdk,
    conn,
    login.cookie,
    'CreateContainerView',
    `${ref({ type: 'ViewManager', id: views })}${ref({ type: 'Folder', id: folder }, 'container')}<type>HostSystem</type><type>VirtualMachine</type><type>Datastore</type><recursive>true</recursive>`,
  );
  const about = at(content, 'about');
  return {
    cookie: login.cookie,
    manager,
    product: [textAt(about, 'name'), textAt(about, 'version')].filter(Boolean).join(' '),
    vcenter: textAt(about, 'apiType') === 'VirtualCenter',
    collector,
    perf: id('perfManager'),
    view: textAt(view.body, 'returnval') ?? '',
  };
}

const keyOf = (c: Conn) => JSON.stringify(c);

function sessionOf(sdk: Sdk, conn: Conn): Promise<Session> {
  const key = keyOf(conn);
  const have = sessions.get(key);
  if (have) return have.session;
  const no = refused.get(key);
  if (no && Date.now() - no.at < RETRY_LOGIN_MS) return Promise.reject(no.err);
  const entry = { sdk, conn, session: open(sdk, conn) };
  sessions.set(key, entry);
  entry.session.then(
    () => refused.delete(key),
    (err: Error) => {
      if (sessions.get(key) === entry) sessions.delete(key);
      if (err instanceof Fault && err.kind === 'InvalidLogin') {
        refused.set(key, { at: Date.now(), err });
      }
    },
  );
  return entry.session;
}

/** Run with a session; one that has expired (30 idle minutes, a restart) is replaced once. */
async function using<T>(sdk: Sdk, conn: Conn, run: (s: Session) => Promise<T>): Promise<T> {
  const opened = sessionOf(sdk, conn);
  try {
    return await run(await opened);
  } catch (err) {
    // A view that is gone (ManagedObjectNotFound) means the host started anew, too.
    const stale =
      err instanceof Fault && ['NotAuthenticated', 'ManagedObjectNotFound'].includes(err.kind);
    if (!stale) throw err;
    const key = keyOf(conn);
    if (sessions.get(key)?.session === opened) sessions.delete(key);
    return run(await sessionOf(sdk, conn));
  }
}

/** Sign out everywhere: a host keeps few sessions. */
export async function closeSessions() {
  const open = [...sessions.values()];
  forgetSessions();
  await Promise.all(
    open.map(async ({ sdk, conn, session }) => {
      try {
        const { cookie, manager } = await session;
        await call(sdk, conn, cookie, 'Logout', ref({ type: 'SessionManager', id: manager }));
      } catch {
        // It expires by itself.
      }
    }),
  );
}

export function forgetSessions() {
  sessions.clear();
  refused.clear();
}

// ── Reading properties ─────────────────────────────────────────────────────────────────────

interface Found extends Ref {
  props: Map<string, Node>;
}

/** Properties by type, of one object or of everything in the view. */
async function retrieve(
  sdk: Sdk,
  conn: Conn,
  s: Session,
  wanted: Record<string, string[]>,
  of?: Ref,
): Promise<Found[]> {
  const self = ref({ type: 'PropertyCollector', id: s.collector });
  const sets = Object.entries(wanted)
    .map(
      ([type, paths]) =>
        `<propSet><type>${type}</type>${paths.map((p) => `<pathSet>${p}</pathSet>`).join('')}</propSet>`,
    )
    .join('');
  const objects = of
    ? `<objectSet>${ref(of, 'obj')}</objectSet>`
    : `<objectSet>${ref({ type: 'ContainerView', id: s.view }, 'obj')}<skip>true</skip><selectSet xsi:type="TraversalSpec"><name>all</name><type>ContainerView</type><path>view</path><skip>false</skip></selectSet></objectSet>`;
  const out: Found[] = [];
  let { body } = await call(
    sdk,
    conn,
    s.cookie,
    'RetrievePropertiesEx',
    `${self}<specSet>${sets}${objects}</specSet><options/>`,
  );
  // Large answers come in parts.
  for (let part = 0; part < 20; part++) {
    const result = at(body, 'returnval');
    for (const o of all(result, 'objects')) {
      const obj = at(o, 'obj');
      if (!obj) continue;
      const props = new Map<string, Node>();
      for (const p of all(o, 'propSet')) {
        const [name, val] = [textAt(p, 'name'), at(p, 'val')];
        if (name && val) props.set(name, val);
      }
      out.push({ type: obj.attrs.type ?? '', id: obj.text, props });
    }
    const token = textAt(result, 'token');
    if (!token) break;
    ({ body } = await call(
      sdk,
      conn,
      s.cookie,
      'ContinueRetrievePropertiesEx',
      `${self}<token>${escape(token)}</token>`,
    ));
  }
  return out;
}

const str = (f: Found, name: string) => f.props.get(name)?.text.trim() || null;
const num = (f: Found, name: string) => {
  const v = str(f, name);
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
const MiB = 2 ** 20;
const ratio = (part: number | null, whole: number | null) =>
  part === null || !whole ? null : Math.max(0, Math.min(100, (part / whole) * 100));

const HOST = [
  'name',
  'runtime.connectionState',
  'summary.hardware.cpuMhz',
  'summary.hardware.numCpuCores',
  'summary.hardware.memorySize',
  'summary.quickStats.overallCpuUsage',
  'summary.quickStats.overallMemoryUsage',
  'summary.quickStats.uptime',
  'configManager.autoStartManager',
];
const VM = [
  'name',
  'runtime.powerState',
  'runtime.connectionState',
  'runtime.host',
  'runtime.question',
  'runtime.maxCpuUsage',
  'summary.config.template',
  'summary.config.numCpu',
  'summary.config.memorySizeMB',
  'summary.quickStats.overallCpuUsage',
  'summary.quickStats.guestMemoryUsage',
  'summary.quickStats.uptimeSeconds',
];
const STORE = ['name', 'summary.capacity', 'summary.freeSpace', 'summary.accessible'];

function stateOf(f: Found): [State, string] {
  const connection = str(f, 'runtime.connectionState');
  if (connection && connection !== 'connected') {
    return connection === 'disconnected'
      ? ['unknown', 'not reporting']
      : ['error', 'missing its files'];
  }
  // ESXi halts one until someone answers, mostly because its datastore is full.
  if (f.props.has('runtime.question')) return ['error', 'halted, waiting for an answer in ESXi'];
  switch (str(f, 'runtime.powerState')) {
    case 'poweredOn':
      return ['running', 'running'];
    case 'poweredOff':
      return ['stopped', 'stopped'];
    case 'suspended':
      return ['stopped', 'suspended'];
    default:
      return ['unknown', 'not reporting'];
  }
}

const idOf = (g: Guest) => g.id.slice('vm/'.length);

const BOOT_MS = 10 * 60_000;

/** Which ones start with their host: one list per host, which hardly ever changes. */
async function bootOf(sdk: Sdk, conn: Conn, s: Session, hosts: Found[]) {
  if (s.boot && Date.now() - s.boot.at < BOOT_MS) return s.boot.on;
  const on = new Map<string, boolean>();
  await Promise.all(
    hosts.slice(0, 8).map(async (h) => {
      const id = str(h, 'configManager.autoStartManager');
      if (!id) return;
      try {
        const [m] = await retrieve(
          sdk,
          conn,
          s,
          { HostAutoStartManager: ['config'] },
          { type: 'HostAutoStartManager', id },
        );
        const config = m?.props.get('config');
        const enabled = textAt(config, 'defaults', 'enabled') === 'true';
        for (const p of all(config, 'powerInfo')) {
          const vm = textAt(p, 'key');
          const action = textAt(p, 'startAction')?.toLowerCase();
          if (vm) on.set(vm, enabled && action === 'poweron');
        }
        // Not listed: not started.
        on.set(`host ${h.id}`, true);
      } catch {
        // The account may not see it: then it isn't known.
      }
    }),
  );
  s.boot = { at: Date.now(), on };
  return on;
}

async function read(sdk: Sdk, conn: Conn, s: Session): Promise<Cluster> {
  const found = await retrieve(sdk, conn, s, {
    HostSystem: HOST,
    VirtualMachine: VM,
    Datastore: STORE,
  });
  const of = (type: string) => found.filter((f) => f.type === type);
  const hosts = of('HostSystem');
  const boot = await bootOf(sdk, conn, s, hosts);
  const nameOf = new Map(
    hosts.map((h) => {
      const name = str(h, 'name') ?? h.id;
      // A host that was never given a name.
      return [h.id, /^localhost(\.|$)/.test(name) ? new URL(conn.base).hostname : name];
    }),
  );
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  return {
    hosts: hosts
      .map((h) => {
        const online = (str(h, 'runtime.connectionState') ?? 'connected') === 'connected';
        const cores = num(h, 'summary.hardware.numCpuCores');
        const mhz = (num(h, 'summary.hardware.cpuMhz') ?? 0) * (cores ?? 0);
        const mem = num(h, 'summary.quickStats.overallMemoryUsage');
        return {
          name: nameOf.get(h.id)!,
          online,
          cpuPct: online ? ratio(num(h, 'summary.quickStats.overallCpuUsage'), mhz) : null,
          cores,
          memBytes: online && mem !== null ? mem * MiB : null,
          maxMemBytes: num(h, 'summary.hardware.memorySize'),
          uptimeSec: online ? num(h, 'summary.quickStats.uptime') : null,
        };
      })
      .sort(byName),
    guests: of('VirtualMachine')
      .filter((v) => str(v, 'summary.config.template') !== 'true')
      .map((v): Guest => {
        const [state, label] = stateOf(v);
        const live = str(v, 'runtime.powerState') === 'poweredOn' && state !== 'unknown';
        const mem = num(v, 'summary.quickStats.guestMemoryUsage');
        const total = num(v, 'summary.config.memorySizeMB');
        const host = str(v, 'runtime.host') ?? '';
        return {
          id: `vm/${v.id}`,
          // "12" on a host, "vm-12" in vCenter.
          number: Number(/\d+$/.exec(v.id)?.[0] ?? 0),
          name: decodeName(str(v, 'name') ?? v.id),
          kind: 'vm',
          host: nameOf.get(host) ?? '',
          state,
          label,
          busy: null,
          cpuPct: live
            ? ratio(num(v, 'summary.quickStats.overallCpuUsage'), num(v, 'runtime.maxCpuUsage'))
            : null,
          cpus: num(v, 'summary.config.numCpu'),
          memBytes: live && mem !== null ? mem * MiB : null,
          maxMemBytes: total === null ? null : total * MiB,
          uptimeSec: live ? num(v, 'summary.quickStats.uptimeSeconds') : null,
          tags: [],
          startsWithHost: boot.get(v.id) ?? (boot.has(`host ${host}`) ? false : null),
        };
      })
      .sort(byName),
    stores: of('Datastore')
      .flatMap((d) => {
        const [size, free] = [num(d, 'summary.capacity'), num(d, 'summary.freeSpace')];
        if (!size || free === null || str(d, 'summary.accessible') === 'false') return [];
        const name = decodeName(str(d, 'name') ?? d.id);
        return [{ name, host: null, usedPct: ((size - free) / size) * 100 }];
      })
      .sort(byName),
  };
}

/** VMware escapes %, / and \ in names as in a URL. */
const decodeName = (n: string) =>
  n.replace(/%(25|2f|5c)/gi, (_, c: string) => String.fromCharCode(parseInt(c, 16)));

/** Snapshots are a tree. */
function snapshotsOf(list: Node[]): { count: number; latest: string | null } {
  let count = 0;
  let latest = 0;
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      count++;
      latest = Math.max(latest, Date.parse(textAt(n, 'createTime') ?? '') || 0);
      walk(all(n, 'childSnapshotList'));
    }
  };
  walk(list);
  return { count, latest: latest ? new Date(latest).toISOString() : null };
}

// ── History ────────────────────────────────────────────────────────────────────────────────

async function countersOf(sdk: Sdk, conn: Conn, s: Session) {
  const type = 'PerformanceManager';
  const [m] = await retrieve(sdk, conn, s, { [type]: ['perfCounter'] }, { type, id: s.perf! });
  const list = all(m?.props.get('perfCounter'), 'PerfCounterInfo');
  const id = (group: string) =>
    textAt(
      list.find(
        (c) =>
          textAt(c, 'groupInfo', 'key') === group &&
          textAt(c, 'nameInfo', 'key') === 'usage' &&
          textAt(c, 'rollupType') === 'average',
      ),
      'key',
    );
  const [cpu, mem] = [id('cpu'), id('mem')];
  return cpu && mem ? { cpu, mem } : null;
}

/** Seconds between points: a host has 20 s for an hour and 5 min for a day; the rest is vCenter's. */
const INTERVAL: Record<Range, [step: number, span: number]> = {
  '1h': [20, 3600],
  '24h': [300, 86_400],
  '7d': [1800, 7 * 86_400],
};

async function history(sdk: Sdk, conn: Conn, s: Session, g: Guest, range: Range): Promise<History> {
  const empty = { x: [], cpu: [], mem: [] };
  if (!s.perf) return empty;
  s.counters ??= countersOf(sdk, conn, s);
  const counters = await s.counters.catch((err: unknown) => {
    delete s.counters;
    throw err;
  });
  if (!counters) return empty;
  const [step, span] = INTERVAL[range];
  const { body } = await call(
    sdk,
    conn,
    s.cookie,
    'QueryPerf',
    `${ref({ type: 'PerformanceManager', id: s.perf })}<querySpec>${ref({ type: 'VirtualMachine', id: idOf(g) }, 'entity')}` +
      // The latest ones by number, so a host whose clock is off still answers.
      (range === '1h'
        ? `<maxSample>${span / step}</maxSample>`
        : `<startTime>${new Date(Date.now() - span * 1000).toISOString()}</startTime>`) +
      [counters.cpu, counters.mem]
        .map((c) => `<metricId><counterId>${escape(c)}</counterId><instance></instance></metricId>`)
        .join('') +
      `<intervalId>${step}</intervalId><format>csv</format></querySpec>`,
  );
  const r = at(body, 'returnval');
  // "20,2026-12-23T20:00:00Z,20,2026-12-23T20:00:20Z": every second one is a time.
  const x = (textAt(r, 'sampleInfoCSV') ?? '')
    .split(',')
    .filter((_, i) => i % 2 === 1)
    .map((t) => Math.round(Date.parse(t) / 1000));
  const values = (counter: string) => {
    const v = all(r, 'value').find((n) => textAt(n, 'id', 'counterId') === counter);
    const list = (textAt(v, 'value') ?? '').split(',');
    // Hundredths of a percent; -1: no reading.
    return x.map((_, i) => {
      const n = list[i] ? Number(list[i]) : NaN;
      return n >= 0 ? Math.min(100, n / 100) : null;
    });
  };
  const [cpu, mem] = [values(counters.cpu), values(counters.mem)];
  const order = x.map((_, i) => i).sort((a, b) => x[a]! - x[b]!);
  return {
    x: order.map((i) => x[i]!),
    cpu: order.map((i) => cpu[i] ?? null),
    mem: order.map((i) => {
      const p = mem[i];
      return p == null || g.maxMemBytes === null ? null : (p / 100) * g.maxMemBytes;
    }),
  };
}

// ── Start, shut down, restart ──────────────────────────────────────────────────────────────

const METHOD = { start: 'PowerOnVM_Task', shutdown: 'ShutdownGuest', restart: 'RebootGuest' };

export function esxi(
  sdk: Sdk,
  config: Record<string, Json>,
  secrets: Record<string, string>,
): Platform {
  const base = originOf(config.url, 'ESXi');
  const user = typeof config.username === 'string' ? config.username.trim() : '';
  const password = secrets.password ?? '';
  if (!user || !password) throw new VmsError('Set the user name and password.');
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  const conn: Conn = { base, user, password, ...(caCert ? { caCert } : {}) };
  const run = <T>(f: (s: Session) => Promise<T>) => using(sdk, conn, f);
  return {
    name: 'ESXi',
    key: keyOf(conn),
    base,
    powerHelp:
      "The ESXi account may only look. To let Colony do this, give it a role with the Virtual machine › Interaction rights to power on and off; the module's README says how.",
    read: () => run((s) => read(sdk, conn, s)),
    version: () => run(async (s) => s.product),
    history: (g, range) => run((s) => history(sdk, conn, s, g, range)),
    detail: (g) =>
      run(async (s) => {
        const [v] = await retrieve(
          sdk,
          conn,
          s,
          {
            VirtualMachine: [
              'summary.config.guestFullName',
              'guest.guestFullName',
              'guest.net',
              'guest.ipAddress',
              'snapshot',
            ],
          },
          { type: 'VirtualMachine', id: idOf(g) },
        );
        const ips = all(v?.props.get('guest.net'), 'GuestNicInfo')
          // Networks inside the guest (Docker's) aren't connected to one of the host's.
          .filter((n) => textAt(n, 'network'))
          .flatMap((n) => all(n, 'ipAddress').map((i) => i.text));
        const main = v && str(v, 'guest.ipAddress');
        return {
          // What VMware Tools sees, or else what was chosen when it was made.
          os: v ? (str(v, 'guest.guestFullName') ?? str(v, 'summary.config.guestFullName')) : null,
          startsWithHost: g.startsWithHost ?? null,
          addresses: [...new Set([...(main ? [main] : []), ...ips])]
            .filter((ip) => !/^(fe80:|169\.254\.)/i.test(ip))
            .slice(0, 10),
          snapshots: v ? snapshotsOf(all(v.props.get('snapshot'), 'rootSnapshotList')) : null,
          ranges: s.vcenter ? ['1h', '24h', '7d'] : ['1h', '24h'],
          link: s.vcenter ? `${base}/ui/` : `${base}/ui/#/host/vms/${encodeURIComponent(idOf(g))}`,
        };
      }),
    power: (g, what) =>
      run(async (s) => {
        const vm = ref({ type: 'VirtualMachine', id: idOf(g) });
        const { body } = await call(sdk, conn, s.cookie, METHOD[what], vm);
        // The other two only pass the request on to VMware Tools.
        if (what !== 'start') return false;
        const task = textAt(body, 'returnval');
        for (let i = 0; task && i < 8; i++) {
          const found = await retrieve(
            sdk,
            conn,
            s,
            { Task: ['info.state', 'info.error'] },
            { type: 'Task', id: task },
          ).catch(() => null);
          if (!found?.[0]) return false; // It was asked; only following it failed.
          const state = str(found[0], 'info.state');
          if (state === 'success') return true;
          if (state === 'error') {
            const e = found[0].props.get('info.error');
            const kind = at(e, 'fault')?.attrs['xsi:type'] ?? '';
            throw new Fault(
              kind,
              FAULTS[kind] ??
                `ESXi says: ${(textAt(e, 'localizedMessage') || kind || 'it failed').slice(0, 300)}`,
            );
          }
          await sleep(1_000);
        }
        return false;
      }).catch((err: unknown) => {
        if (err instanceof Fault && err.kind === 'NoPermission') {
          throw new VmsError(err.message, 403);
        }
        throw err;
      }),
  };
}
