import {
  defineModule,
  type AttentionItem,
  type CheckResult,
  type Json,
  type Sdk,
} from '@colony/sdk';

/**
 * Apps: app tiles. The tile's data is what the shell can't know on its own: whether the app
 * is up (an HTTP check the core runs, `sdk.checks`), how fast it answers, the device it runs
 * on and the health of a linked integration. Opening the app happens in the browser.
 */

export interface TileOptions {
  name?: string;
  url?: string;
  checkUrl?: string;
  status?: boolean;
  ping?: boolean;
  deviceId?: number;
}

export interface TileData {
  check: Pick<
    CheckResult,
    'state' | 'httpStatus' | 'responseMs' | 'connectMs' | 'reason' | 'checkedAt'
  > | null;
  device: { id: number; name: string; address: string | null } | null;
  integration: { name: string; type: string; state: string; reason: string | null } | null;
}

const MOCK: TileData['check'] = {
  state: 'up',
  httpStatus: 200,
  responseMs: 23,
  connectMs: 2,
  reason: null,
  checkedAt: new Date(0).toISOString(),
};

/** What a tile is called and opens, for "Needs attention" (kv `tile:<widget id>`). */
interface Known {
  name: string;
  url: string;
}
/** Kept as long as the core keeps a check nobody asks about; written again every few hours. */
const KNOWN_SEC = 24 * 3600;
const known = new Map<string, { at: number; text: string }>();

async function remember(sdk: Sdk, widgetId: string, tile: Known) {
  const text = JSON.stringify(tile);
  const last = known.get(widgetId);
  if (last?.text === text && Date.now() - last.at < 6 * 3600_000) return;
  known.set(widgetId, { at: Date.now(), text });
  await sdk.kv.set(`tile:${widgetId}`, { ...tile }, { ttlSec: KNOWN_SEC });
}

export default defineModule({
  /** Apps whose tile was on a board someone looked at in the last day and that are down. */
  async attention({ sdk }) {
    const tiles = new Map(
      (await sdk.kv.list('tile:')).map((r) => [r.key, r.value as unknown as Known]),
    );
    const out = new Map<string, AttentionItem>();
    for (const c of await sdk.checks.list()) {
      const tile = tiles.get(c.key);
      if (c.state !== 'down' || !tile) continue;
      // The same app on two boards is one problem.
      out.set(c.url, {
        key: c.url.slice(0, 200),
        title: `${tile.name} doesn't answer`,
        ...(c.reason ? { detail: c.reason } : {}),
        severity: 'critical',
        ...(/^https?:\/\//i.test(tile.url) ? { href: tile.url } : {}),
      });
    }
    return [...out.values()];
  },

  widgets: {
    async tile(raw, { sdk, widgetId, integration }) {
      const o = raw as TileOptions;
      const out: TileData = { check: null, device: null, integration: null };
      const target = o.checkUrl || o.url;
      if ((o.status !== false || o.ping) && target) {
        if (sdk.mock) out.check = MOCK;
        else {
          const r = await sdk.checks.http(`tile:${widgetId}`, { url: target, intervalSec: 60 });
          // Only the dot says "tell me when it's down"; `ping` alone is about speed.
          if (o.status !== false)
            await remember(sdk, widgetId, { name: o.name || target, url: o.url || target });
          out.check = {
            state: r.state,
            httpStatus: r.httpStatus,
            responseMs: r.responseMs,
            connectMs: r.connectMs,
            reason: r.reason,
            checkedAt: r.checkedAt,
          };
        }
      }
      if (typeof o.deviceId === 'number') {
        const d = await sdk.devices.get(o.deviceId);
        if (d) out.device = { id: d.id, name: d.name, address: d.address };
      }
      if (integration) {
        out.integration = {
          name: integration.name,
          type: integration.type,
          state: integration.status?.state ?? 'unknown',
          reason: integration.status?.reason ?? null,
        };
      }
      return out as unknown as Json;
    },
  },
});
