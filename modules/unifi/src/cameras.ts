import type { Sdk, VideoSource } from '@colony/sdk';
import { arr, fetchFrom, str, UnifiError, type Conn } from './unifi.ts';

/**
 * UniFi Protect's official API (`/proxy/protect/integration/v1`), on the same console and with
 * the same key as the Network API. It lists cameras, takes still pictures, and says where a
 * camera's live video is. Colony changes one thing there: it turns on a camera's RTSPS stream
 * the first time someone wants to watch it.
 */
const API = '/proxy/protect/integration/v1';

export interface Camera {
  id: string;
  name: string;
  model: string | null;
  online: boolean;
  /** "offline", "connecting". */
  state: string;
}

export const QUALITIES = ['low', 'medium', 'high'] as const;
export type Quality = (typeof QUALITIES)[number];

type Console = Extract<Conn, { kind: 'console' }>;

/** Cameras come and go rarely; every camera widget and "Needs attention" share an answer. */
const LIST_MS = 25_000;
/** Everyone who sees still pictures of a camera gets the same one for this long. */
const PICTURE_MS = 8_000;
/** Consoles without Protect aren't asked again and again. */
const ABSENT_MS = 10 * 60_000;

const lists = new Map<string, { at: number; answer: Promise<Camera[]> }>();
const pictures = new Map<string, { at: number; answer: Promise<string> }>();
const absent = new Map<string, number>();

export function forgetCameras() {
  lists.clear();
  pictures.clear();
  absent.clear();
}

/** The answer kept under `key`, or a new one; failures aren't kept. */
function shared<T>(
  kept: Map<string, { at: number; answer: Promise<T> }>,
  key: string,
  ms: number,
  ask: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  for (const [k, v] of kept) if (now - v.at >= ms) kept.delete(k);
  const hit = kept.get(key);
  if (hit) return hit.answer;
  const entry = { at: now, answer: ask() };
  kept.set(key, entry);
  entry.answer.catch(() => {
    if (kept.get(key) === entry) kept.delete(key);
  });
  return entry.answer;
}

export function consoleOnly(conn: Conn): Console {
  if (conn.kind !== 'console') {
    throw new UnifiError(
      'Live video needs a UniFi console integration: it goes straight from the console to Colony, not through unifi.ui.com.',
    );
  }
  return conn;
}

const parse = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    // A web page: a console that sends unknown paths to its login.
    throw new UnifiError('There is no UniFi Protect there.', 404);
  }
};

export function camerasOf(sdk: Sdk, conn: Console, fresh = false): Promise<Camera[]> {
  const key = JSON.stringify(conn);
  if (fresh) lists.delete(key);
  return shared(lists, key, LIST_MS, async () => {
    const res = await fetchFrom(sdk, conn, `${API}/cameras`, 'UniFi Protect');
    const raw = parse(res.body);
    if (!Array.isArray(raw)) throw new UnifiError('There is no UniFi Protect there.', 404);
    return arr(raw)
      .map((c): Camera => {
        const state = str(c.state)?.toLowerCase() ?? 'unknown';
        return {
          id: str(c.id) ?? '',
          name: str(c.name) ?? str(c.type) ?? 'Unnamed camera',
          model: str(c.type),
          online: state === 'connected',
          state: state === 'disconnected' ? 'offline' : state,
        };
      })
      .filter((c) => c.id)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  });
}

/** The console's cameras, or null when it has no Protect. */
export async function camerasIfAny(sdk: Sdk, conn: Console, fresh = false) {
  const until = absent.get(conn.base) ?? 0;
  if (!fresh && Date.now() < until) return null;
  try {
    const cameras = await camerasOf(sdk, conn, fresh);
    absent.delete(conn.base);
    return cameras;
  } catch (err) {
    if (!(err instanceof UnifiError) || err.status !== 404) throw err;
    absent.set(conn.base, Date.now() + ABSENT_MS);
    return null;
  }
}

/** The camera a widget shows: by name (or id), or the first one. */
export function choose(cameras: Camera[], wanted: string | null): Camera {
  if (!cameras.length) throw new UnifiError('UniFi Protect has no cameras yet.');
  if (!wanted) return cameras[0]!;
  const w = wanted.toLowerCase();
  const found = cameras.find((c) => c.name.toLowerCase() === w || c.id.toLowerCase() === w);
  if (!found) {
    throw new UnifiError(
      `There is no camera ${wanted}. There is ${cameras.map((c) => c.name).join(', ')}.`,
    );
  }
  return found;
}

/** A still picture as a data: URL. */
export function pictureOf(sdk: Sdk, conn: Console, camera: Camera): Promise<string> {
  return shared(pictures, `${conn.base} ${camera.id}`, PICTURE_MS, async () => {
    const path = `${API}/cameras/${encodeURIComponent(camera.id)}/snapshot`;
    const res = await fetchFrom(sdk, conn, path, 'UniFi Protect', { encoding: 'base64' });
    // JPEG and nothing else: the page shows it as it is.
    if (!res.body.startsWith('/9j/')) throw new UnifiError('The camera gave no picture.');
    return `data:image/jpeg;base64,${res.body}`;
  });
}

/** Where the camera's live video is. */
export async function videoOf(
  sdk: Sdk,
  conn: Console,
  camera: Camera,
  quality: Quality,
): Promise<VideoSource> {
  const path = `${API}/cameras/${encodeURIComponent(camera.id)}/rtsps-stream`;
  const read = async (init?: { method: 'POST'; body: string }) => {
    const res = await fetchFrom(sdk, conn, path, 'UniFi Protect', init);
    const raw = parse(res.body);
    return raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  };
  let streams = await read();
  if (!str(streams[quality])) {
    streams = {
      ...streams,
      ...(await read({ method: 'POST', body: JSON.stringify({ qualities: [quality] }) })),
    };
  }
  // Not every camera has every quality.
  const raw = str(streams[quality]) ?? QUALITIES.map((q) => str(streams[q])).find(Boolean);
  let url: URL;
  try {
    url = new URL(raw ?? '');
  } catch {
    throw new UnifiError(`UniFi Protect gives no video stream for ${camera.name}.`);
  }
  if (url.protocol !== 'rtsps:') throw new UnifiError('UniFi Protect gives no RTSPS stream.');
  // Protect names itself by an IP address of its own choice. The address in the integration is
  // the one Colony may reach, and the one the certificate is for. `enableSrtp` asks for a second
  // layer of encryption inside TLS.
  url.searchParams.delete('enableSrtp');
  const host = new URL(conn.base).hostname;
  return {
    url: `rtsps://${host}:${url.port || '7441'}${url.pathname}${url.search}`,
    ...(conn.caCert ? { caCert: conn.caCert } : {}),
  };
}
