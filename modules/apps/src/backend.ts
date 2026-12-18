import { defineModule, type CheckResult, type Json } from '@colony/sdk';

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

export default defineModule({
  widgets: {
    async tile(raw, { sdk, widgetId, integration }) {
      const o = raw as TileOptions;
      const out: TileData = { check: null, device: null, integration: null };
      const target = o.checkUrl || o.url;
      if ((o.status !== false || o.ping) && target) {
        if (sdk.mock) out.check = MOCK;
        else {
          const r = await sdk.checks.http(`tile:${widgetId}`, { url: target, intervalSec: 60 });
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
