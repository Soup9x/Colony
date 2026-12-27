import type { Json, Sdk } from '@colony/sdk';

/**
 * AMP's web API (`<panel>/API/<Module>/<Method>`, always POST). The panel is AMP's controller, the
 * "ADS" instance: it lists the servers ("instances"). A server's own API, which knows who is
 * playing and starts and stops the game, is reached through the panel and wants a login of its own.
 *
 * AMP blocks an address after a few refused logins (5 in 5 minutes, unless changed), so a refused
 * one isn't tried again for a while.
 */

/** Errors in words someone can act on; their text goes to boards. */
export class AmpError extends Error {}
/** The session ended, or AMP was restarted. */
class SessionError extends AmpError {}
/** AMP said no to the account: trying again won't help. */
class RefusedError extends AmpError {}
/** The account may not do this. */
export class ForbiddenError extends AmpError {}

export type State = 'running' | 'busy' | 'sleeping' | 'stopped' | 'failed' | 'waiting' | 'unknown';

export interface Server {
  id: string;
  /** What the panel's own start command goes by. */
  instanceName: string;
  name: string;
  game: string;
  /** The machine it is on, by the name it has in AMP. */
  host: string;
  /** On the panel's own machine, so at the panel's address. */
  local: boolean;
  state: State;
  label: string;
  /** Whether AMP itself runs for this server; when not, only the panel can start it. */
  instanceRunning: boolean;
  /** Null when it isn't running, or the game doesn't tell AMP. */
  players: number | null;
  maxPlayers: number | null;
  cpuPct: number | null;
  memBytes: number | null;
  maxMemBytes: number | null;
  art: string | null;
  version: string | null;
  endpoints: string[];
}

export interface Panel {
  servers: Server[];
  /** Machines the panel can't reach. */
  offline: string[];
}

export type Power = 'start' | 'stop' | 'restart';

interface Conn {
  base: string;
  user: string;
  password: string;
  caCert: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  let u: URL;
  try {
    u = new URL(str(config.url) ?? '');
  } catch {
    throw new AmpError('Set the address of your AMP panel.');
  }
  if (!/^https?:$/.test(u.protocol)) {
    throw new AmpError('The address has to start with http:// or https://.');
  }
  const user = str(config.username);
  if (!user || !secrets.password) throw new AmpError('Set the user name and password for AMP.');
  return { base: u.origin, user, password: secrets.password, caCert: str(config.caCert) };
}

export const keyOf = (c: Conn) => JSON.stringify([c.base, c.user, c.password]);

// ── Requests ───────────────────────────────────────────────────────────────────────────────

const clean = (text: string, c: Conn) => text.split(c.password).join('…').slice(0, 200);

function explain(err: unknown, c: Conn): Error {
  const e = err as Error & { code?: string };
  const message = err instanceof Error ? err.message : String(err);
  if (e.code === 'ERR_PERMISSION' || e.code === 'ERR_RATE_LIMIT') return e;
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
    return new AmpError(
      c.caCert
        ? "AMP's certificate isn't the one under Certificate to trust, nor issued by it."
        : "Colony doesn't trust AMP's certificate. Edit the integration and paste it under Certificate to trust.",
    );
  }
  if (/ALTNAME/.test(message)) {
    return new AmpError("AMP's certificate is for another name. Use the name it was made for.");
  }
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(message)) {
    return new AmpError("AMP's certificate has expired, or isn't valid yet.");
  }
  return new AmpError(`AMP did not answer: ${clean(message, c)}`);
}

/** The server's own API, through the panel; without one, the panel's. */
const pathOf = (server: string | null, method: string) =>
  `${server ? `/API/ADSModule/Servers/${encodeURIComponent(server)}` : ''}/API/${method}`;

async function post(
  sdk: Sdk,
  c: Conn,
  server: string | null,
  method: string,
  args: Record<string, Json>,
  session: string | null,
): Promise<unknown> {
  let res;
  try {
    res = await sdk.http.fetch(c.base + pathOf(server, method), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // AMP answers other types with a page.
        accept: 'application/json, text/javascript',
        ...(session ? { authorization: `Bearer ${session}` } : {}),
      },
      // Older versions of AMP read the session from the body.
      body: JSON.stringify(session ? { ...args, SESSIONID: session } : args),
      timeoutMs: 8_000,
      ...(c.caCert ? { caCert: c.caCert } : {}),
    });
  } catch (err) {
    throw explain(err, c);
  }
  let body: unknown;
  try {
    body = res.body.trim() ? JSON.parse(res.body) : null;
  } catch {
    throw new AmpError(
      res.ok
        ? 'This address answers, but not as AMP does. Use the one where you open AMP.'
        : `AMP answered with HTTP ${res.status}.`,
    );
  }
  // An error is an object of its own, with HTTP 200 in most versions.
  const o = obj(body);
  const title = str(o?.Title);
  const message = str(o?.Message);
  if (title && (message || 'StackTrace' in o!)) {
    if (/unauthori[sz]ed/i.test(title)) {
      throw !message || /Session\.Exists/i.test(message)
        ? new SessionError('AMP ended the session.')
        : new ForbiddenError(`The AMP account may not do this: ${clean(message, c)}`);
    }
    throw new AmpError(`AMP: ${clean(message ?? title, c)}`);
  }
  if (res.status === 401) throw new SessionError('AMP ended the session.');
  if (res.status === 403) throw new ForbiddenError('The AMP account may not do this.');
  if (!res.ok) throw new AmpError(`AMP answered with HTTP ${res.status}.`);
  return body;
}

// ── Sessions ───────────────────────────────────────────────────────────────────────────────

interface Entry {
  sdk: Sdk;
  conn: Conn;
  server: string | null;
  session: Promise<string>;
}
const sessions = new Map<string, Entry>();
const refused = new Map<string, { at: number; panel: string; err: Error }>();
const RETRY_LOGIN_MS = 10 * 60_000;
/** Servers that may refuse the account before Colony stops asking the others for a while. */
const MAX_REFUSED = 2;

/** `result` of a login that says more than "wrong password". */
const WHY: Record<number, string> = {
  5: 'The AMP account may not open this server.',
  6: 'AMP has suspended this server.',
  20: 'AMP wants this account to change its password first. Sign in to AMP with it once.',
  25: 'This AMP account is disabled.',
  40: 'This AMP account uses two-factor sign-in, which Colony can’t do. Make an account for Colony without it.',
  45: 'AMP wants two-factor sign-in for this account, which Colony can’t do. Make an account for Colony without it.',
  50: 'This AMP account uses two-factor sign-in, which Colony can’t do. Make an account for Colony without it.',
};
const LOGIN_DOWN = 500;

async function login(sdk: Sdk, c: Conn, server: string | null): Promise<string> {
  const r = obj(
    await post(
      sdk,
      c,
      server,
      'Core/Login',
      { username: c.user, password: c.password, token: '', rememberMe: false },
      null,
    ),
  );
  const id = str(r?.sessionID);
  if (r?.success === true && id) return id;
  if (!r || !('success' in r)) {
    throw new AmpError(
      'This address answers, but not as AMP does. Use the one where you open AMP.',
    );
  }
  const code = num(r.result) ?? 0;
  const said = str(r.resultReason);
  if (code === LOGIN_DOWN) throw new AmpError('AMP’s own login server doesn’t answer.');
  throw new RefusedError(
    WHY[code] ??
      `AMP refused the user name or password${said ? ` (${clean(said, c)})` : ''}. Colony waits 10 minutes before it tries the same ones again, because AMP blocks an address after a few wrong tries.`,
  );
}

/** The last sign-in at a server, per panel: they go one by one, so that a refusal stops the rest. */
const queue = new Map<string, Promise<unknown>>();

/** Why not to try this sign-in now, if it was refused lately. */
function blocked(panel: string, key: string, server: string | null): Error | null {
  for (const [k, r] of refused) if (Date.now() - r.at >= RETRY_LOGIN_MS) refused.delete(k);
  const no = refused.get(key);
  if (no || !server) return no?.err ?? null;
  const others = [...refused].filter(([k, r]) => r.panel === panel && k !== `${panel} `);
  return others.length >= MAX_REFUSED ? others[0]![1].err : null;
}

/** `force`: someone asked for this just now, so it is tried whatever happened before. */
function sessionOf(sdk: Sdk, c: Conn, server: string | null, force = false): Promise<string> {
  const panel = keyOf(c);
  const key = `${panel} ${server ?? ''}`;
  const have = sessions.get(key);
  if (have) return have.session;
  const open = async () => {
    const no = force ? null : blocked(panel, key, server);
    if (no) throw no;
    try {
      const id = await login(sdk, c, server);
      refused.delete(key);
      return id;
    } catch (err) {
      if (err instanceof RefusedError) refused.set(key, { at: Date.now(), panel, err });
      throw err;
    }
  };
  const inTurn = server !== null && !force;
  const session = inTurn ? (queue.get(panel) ?? Promise.resolve()).then(open) : open();
  const entry = { sdk, conn: c, server, session };
  sessions.set(key, entry);
  const done = session.catch(() => {
    if (sessions.get(key) === entry) sessions.delete(key);
  });
  if (inTurn) queue.set(panel, done);
  return session;
}

/** Call a method, signed in; once more with a new session when the old one has ended. */
async function call(
  sdk: Sdk,
  c: Conn,
  server: string | null,
  method: string,
  args: Record<string, Json> = {},
  force = false,
): Promise<unknown> {
  const key = `${keyOf(c)} ${server ?? ''}`;
  const opened = sessionOf(sdk, c, server, force);
  try {
    return await post(sdk, c, server, method, args, await opened);
  } catch (err) {
    if (!(err instanceof SessionError)) throw err;
    if (sessions.get(key)?.session === opened) sessions.delete(key);
    return post(sdk, c, server, method, args, await sessionOf(sdk, c, server, force));
  }
}

export function forgetSessions() {
  sessions.clear();
  refused.clear();
  queue.clear();
}

/** Sign out everywhere, so that AMP's list of sessions doesn't fill up. */
export async function closeSessions() {
  const open = [...sessions.values()];
  forgetSessions();
  await Promise.all(
    open.map(async (e) => {
      try {
        await post(e.sdk, e.conn, e.server, 'Core/Logout', {}, await e.session);
      } catch {
        // It ends by itself after five minutes.
      }
    }),
  );
}

// ── Servers ────────────────────────────────────────────────────────────────────────────────

/** AMP's application states. */
const STATES: Record<number, [State, string]> = {
  [-1]: ['stopped', 'stopped'],
  0: ['stopped', 'stopped'],
  5: ['busy', 'getting ready'],
  7: ['busy', 'getting ready'],
  10: ['busy', 'starting'],
  20: ['running', 'running'],
  30: ['busy', 'restarting'],
  40: ['busy', 'stopping'],
  45: ['busy', 'going to sleep'],
  50: ['sleeping', 'asleep'],
  60: ['busy', 'waiting'],
  70: ['busy', 'installing'],
  75: ['busy', 'updating'],
  80: ['waiting', 'needs an answer in AMP'],
  100: ['failed', 'failed'],
  200: ['stopped', 'suspended'],
  250: ['busy', 'in maintenance'],
};
const READY = 20;
const isUp = (s: State) => s === 'running' || s === 'sleeping';

/** `steam:105600`, or an address. Anything else is a picture inside AMP, behind its login. */
function artOf(source: unknown): string | null {
  const s = str(source) ?? '';
  const steam = /^steam:(\d{1,10})$/i.exec(s);
  if (steam) {
    return `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${steam[1]}/header.jpg`;
  }
  const url = s.replace(/^url:/i, '');
  return /^https:\/\/[^\s"']+$/.test(url) ? url : null;
}

function metric(metrics: Obj | null, name: string) {
  const m = obj(metrics?.[name]);
  return { raw: num(m?.RawValue), max: num(m?.MaxValue), pct: num(m?.Percent) };
}

const MB = 2 ** 20;

function serverOf(i: Obj, host: string, local: boolean): Server | null {
  const id = str(i.InstanceID);
  const instanceName = str(i.InstanceName);
  if (!id || !instanceName) return null;
  const module = str(i.Module) ?? '';
  if (/^ADS/i.test(module)) return null;
  const instanceRunning = i.Running === true;
  const [state, label]: [State, string] =
    i.Suspended === true
      ? STATES[200]!
      : instanceRunning
        ? (STATES[num(i.AppState) ?? 999] ?? ['unknown', 'state unknown'])
        : STATES[0]!;
  const metrics = obj(i.Metrics);
  const [users, cpu, mem] = ['Active Users', 'CPU Usage', 'Memory Usage'].map((n) =>
    metric(metrics, n),
  ) as [ReturnType<typeof metric>, ReturnType<typeof metric>, ReturnType<typeof metric>];
  const on = isUp(state) || state === 'unknown';
  return {
    id,
    instanceName,
    name: str(i.FriendlyName) ?? instanceName,
    game: str(i.ModuleDisplayName) ?? (module.replace(/Module$/, '') || 'Game server'),
    host,
    local,
    state,
    label,
    instanceRunning,
    // 0 of 0 is a game AMP can't count players for.
    players: on && (users.max || users.raw) ? users.raw : null,
    maxPlayers: users.max || null,
    cpuPct: on ? (cpu.pct ?? cpu.raw) : null,
    memBytes: on && mem.raw !== null ? mem.raw * MB : null,
    maxMemBytes: mem.max ? mem.max * MB : null,
    art: artOf(i.DisplayImageSource),
    version: str(i.AMPVersion),
    endpoints: (Array.isArray(i.ApplicationEndpoints) ? i.ApplicationEndpoints : [])
      .map(obj)
      .filter((e) => !/sftp/i.test(str(e?.DisplayName) ?? ''))
      .map((e) => str(e?.Endpoint))
      .filter((e) => e !== null),
  };
}

export async function readPanel(sdk: Sdk, c: Conn): Promise<Panel> {
  const list = await call(sdk, c, null, 'ADSModule/GetInstances', { ForceIncludeSelf: false });
  if (!Array.isArray(list)) throw new AmpError('AMP gave no list of servers.');
  const targets = list.map(obj).filter((t) => t !== null);
  const servers = targets.flatMap((t) => {
    const host = str(t.FriendlyName) ?? 'AMP';
    const all = Array.isArray(t.AvailableInstances) ? t.AvailableInstances : [];
    return all.map((i) => serverOf(obj(i) ?? {}, host, t.IsRemote !== true));
  });
  return {
    servers: servers.filter((s) => s !== null).sort((a, b) => a.name.localeCompare(b.name)),
    // 10 offline, 15 unavailable, 16 it refused the panel.
    offline: targets
      .filter((t) => t.IsRemote === true && [10, 15, 16].includes(num(t.State) ?? 20))
      .map((t) => str(t.FriendlyName) ?? 'A machine'),
  };
}

/** Who is playing: a map from the game's own id to the name. */
export async function readPlayers(sdk: Sdk, c: Conn, s: Server): Promise<string[]> {
  const users = obj(await call(sdk, c, s.id, 'Core/GetUserList'));
  return Object.values(users ?? {})
    .map(str)
    .filter((n) => n !== null)
    .map((n) => n.slice(0, 60))
    .sort((a, b) => a.localeCompare(b));
}

/** "0:02:13:45" or "2.03:04:05.678" in seconds. */
export function uptimeSec(v: unknown): number | null {
  const parts = (str(v) ?? '').replace(/\.\d{3,}$/, '').split(/[:.]/);
  if (parts.length < 3 || parts.length > 4 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const [sec, min, hour, day = 0] = parts.map(Number).reverse() as [
    number,
    number,
    number,
    number?,
  ];
  return day * 86400 + hour * 3600 + min * 60 + sec;
}

export async function readUptime(sdk: Sdk, c: Conn, s: Server) {
  return uptimeSec(obj(await call(sdk, c, s.id, 'Core/GetStatus'))?.Uptime);
}

// ── Start and stop ─────────────────────────────────────────────────────────────────────────

/** Most methods answer `{ Status, Reason }`; stopping answers nothing. */
function check(answer: unknown, c: Conn) {
  const a = obj(answer);
  if (a?.Status === false) {
    throw new AmpError(`AMP: ${clean(str(a.Reason) ?? 'it didn’t work, without a reason', c)}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long AMP gets to load before it can be told to start the game. */
export const wait = { forMs: 20_000, everyMs: 2_000 };

/** Returns false when AMP is still loading, so that the game itself couldn't be started yet. */
export async function power(sdk: Sdk, c: Conn, s: Server, what: Power): Promise<boolean> {
  const own = (method: string) => call(sdk, c, s.id, method, {}, true);
  if (what !== 'start' || s.instanceRunning) {
    check(await own({ start: 'Core/Start', stop: 'Core/Stop', restart: 'Core/Restart' }[what]), c);
    return true;
  }
  check(await call(sdk, c, null, 'ADSModule/StartInstance', { InstanceName: s.instanceName }), c);
  const until = Date.now() + wait.forMs;
  do {
    await sleep(wait.everyMs);
    let state: number;
    try {
      state = num(obj(await own('Core/GetStatus'))?.State) ?? 0;
    } catch (err) {
      if (err instanceof RefusedError || err instanceof ForbiddenError) throw err;
      continue; // not up yet
    }
    // It may be set to start the game by itself.
    if (state > 0 && state <= READY) return true;
    check(await own('Core/Start'), c);
    return true;
  } while (Date.now() < until);
  return false;
}
