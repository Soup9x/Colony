import {
  defineModule,
  type AttentionItem,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import type { Reading, State } from './bambu.ts';
import { Camera, videoOf } from './camera.ts';
import { BambuError, Link, printerOf, type Printer } from './link.ts';

/** One printer on a board. */
export interface PrinterView {
  id: number;
  name: string;
  model: string;
  /** Null while it can't be read; `note` says why. */
  reading: Reading | null;
  /** It's off (or away), which is nothing to worry about. */
  off: boolean;
  note: string | null;
  /** When the last print ended, when Colony saw it. */
  endedAt: string | null;
}
export interface PrintersData {
  printers: PrinterView[];
}
export interface CameraData {
  name: string;
  model: string;
  kind: 'video' | 'pictures';
  /** Why there is nothing to see. */
  hint: string | null;
  state: State | null;
  percent: number;
  minutesLeft: number | null;
  /** For visitors of a public board, when the widget allows it: they can't ask for pictures. */
  picture?: string;
}

const links = new Map<string, Link>();
const cameras = new Map<string, Camera>();
/** What people call each printer, by serial number: checks don't say. */
const names = new Map<string, string>();
const states = new Map<string, State>();

/** For tests, and when the module stops. */
export function forget() {
  for (const l of links.values()) l.stop();
  for (const c of cameras.values()) c.stop();
  for (const m of [links, cameras, names, states]) m.clear();
}

const keyOf = (p: Printer) => JSON.stringify([p.host, p.serial, p.code, p.caCert]);

function linkOf(sdk: Sdk, printer: Printer): Link {
  const key = keyOf(printer);
  let link = links.get(key);
  if (!link) {
    const made = new Link(sdk, printer, (r) => {
      void changed(sdk, printer, r).catch((e: Error) => sdk.log.error(e.message));
      // The same printer with an old address or access code.
      for (const [k, other] of links) {
        if (other === made || other.printer.serial !== printer.serial) continue;
        other.stop();
        links.delete(k);
      }
    });
    links.set(key, (link = made));
  }
  return link;
}

function cameraOf(sdk: Sdk, printer: Printer): Camera {
  const key = keyOf(printer);
  let camera = cameras.get(key);
  if (!camera) cameras.set(key, (camera = new Camera(sdk, printer)));
  return camera;
}

const CANCELED_MS = 5_000;
const BUSY: State[] = ['printing', 'preparing', 'paused'];

/** Compare with what the printer did before, and tell Colony when a print ends or stops. */
async function changed(sdk: Sdk, p: Printer, r: Reading) {
  const before = states.get(p.serial);
  if (before === r.state) return;
  states.set(p.serial, r.state);
  if (before === undefined) return;
  const what = { printer: names.get(p.serial) ?? p.model.name, print: r.job };
  if (BUSY.includes(before) && !BUSY.includes(r.state) && r.state !== 'unknown') {
    await sdk.kv.set(`ended:${p.serial}`, new Date().toISOString());
    if (r.state === 'finished') await sdk.events.publish('print.finished', what);
    // Canceling looks like failing until the printer adds why, which may take a moment.
    if (r.state === 'failed') {
      setTimeout(() => {
        if (states.get(p.serial) !== 'failed') return;
        sdk.events.publish('print.failed', what).catch((e: Error) => sdk.log.error(e.message));
      }, CANCELED_MS);
    }
  }
  if (r.state === 'paused' && !r.byChoice) {
    await sdk.events.publish('print.paused', { ...what, reason: r.stage });
  }
}

const bambuOnly = (i: WidgetIntegration) => i.type === 'bambu.printer';

async function viewOf(sdk: Sdk, i: WidgetIntegration): Promise<PrinterView> {
  const p = printerOf(i.config, i.secrets);
  names.set(p.serial, i.name);
  const view = { id: i.id, name: i.name, model: p.model.name };
  try {
    const reading = await linkOf(sdk, p).reading();
    const ended = BUSY.includes(reading.state)
      ? null
      : await sdk.kv.get<string>(`ended:${p.serial}`);
    return { ...view, reading, off: false, note: null, endedAt: ended ?? null };
  } catch (err) {
    const off = err instanceof BambuError && err.why === 'off';
    return { ...view, reading: null, off, note: (err as Error).message, endedAt: null };
  }
}

function theOne(ctx: WidgetContext): WidgetIntegration {
  if (!ctx.integration || !bambuOnly(ctx.integration)) {
    throw new BambuError(
      'Choose your printer in this widget’s settings. Add it under Admin → Integrations first.',
    );
  }
  return ctx.integration;
}

const doing: Record<State, string> = {
  printing: 'printing',
  preparing: 'preparing a print',
  paused: 'paused',
  finished: 'finished its last print',
  failed: 'its last print failed',
  canceled: 'its last print was canceled',
  idle: 'ready',
  unknown: 'connected',
};

const LIVEVIEW_OFF =
  'Live video is off at the printer. Turn on “LAN Only Liveview” in its settings.';

async function test(
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  const p = printerOf(config, secrets);
  const seen = `seen:${p.serial}`;
  try {
    const r = await linkOf(sdk, p).again();
    await sdk.kv.set(seen, p.host);
    const now = r.state === 'printing' ? `printing, ${r.percent}% done` : doing[r.state];
    const video = r.liveview === false && p.model.camera === 'video' ? ` ${LIVEVIEW_OFF}` : '';
    return { state: 'up', reason: `${p.model.name}: ${now}.${video}` };
  } catch (err) {
    const reason = (err as Error).message;
    // Printers are turned off after use: that is no outage, once one has worked.
    const off = err instanceof BambuError && err.why === 'off';
    if (off && (await sdk.kv.get<string>(seen)) === p.host) return { state: 'unknown', reason };
    return { state: 'down', reason };
  }
}

function attentionOf(v: PrinterView): AttentionItem[] {
  const r = v.reading;
  if (!r) return [];
  const job = r.job ? { detail: r.job } : {};
  const serious = r.troubles.filter((t) => t.severity !== 'info');
  if (r.state === 'paused' && !r.byChoice) {
    const [why] = serious;
    return [
      {
        key: `${v.id}:paused`,
        title: `${v.name} is paused${r.stage ? `: ${r.stage.toLowerCase().replace(/\bams\b/g, 'AMS')}` : ''}`,
        severity: 'critical',
        ...job,
        ...(why ? { href: why.url } : {}),
      },
    ];
  }
  const lines: AttentionItem[] = serious.map((t) => ({
    key: `${v.id}:${t.code}`,
    title: `${v.name} reports a problem: ${t.part}`,
    detail: `Bambu code ${t.code}`,
    severity: t.severity === 'critical' ? 'critical' : 'warning',
    href: t.url,
  }));
  if (r.state === 'failed') {
    lines.unshift({
      key: `${v.id}:failed:${v.endedAt ?? ''}`,
      title: `A print failed on ${v.name}`,
      severity: 'warning',
      ...job,
      ...(v.endedAt ? { since: v.endedAt } : {}),
    });
  }
  return lines;
}

export default defineModule({
  onEnable(sdk) {
    sdk.schedule.every(
      '30s',
      () => {
        for (const [key, link] of links) if (!link.tick()) links.delete(key);
        for (const [key, camera] of cameras) if (!camera.tick()) cameras.delete(key);
      },
      { name: 'connections' },
    );
  },
  onDisable: forget,

  integrations: {
    printer: { test: (config, secrets, { sdk }) => test(config, secrets, sdk) },
  },

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const mine = integrations.filter((i) => bambuOnly(i) && i.status?.state !== 'down');
    return (await Promise.all(mine.map((i) => viewOf(sdk, i)))).flatMap(attentionOf);
  },

  widgets: {
    async printers(_options, ctx): Promise<PrintersData> {
      const all = (ctx.integration ? [ctx.integration] : (ctx.integrations ?? [])).filter(
        bambuOnly,
      );
      if (!all.length) {
        throw new BambuError('Add your printer under Admin → Integrations first.');
      }
      return { printers: await Promise.all(all.map((i) => viewOf(ctx.sdk, i))) };
    },

    async camera(options, ctx): Promise<CameraData | { picture: string }> {
      const i = theOne(ctx);
      const p = printerOf(i.config, i.secrets);
      const pictures = p.model.camera === 'pictures';
      if (ctx.params.picture) {
        if (!pictures) throw new BambuError('This printer only has live video.');
        return { picture: await cameraOf(ctx.sdk, p).picture() };
      }
      const v = await viewOf(ctx.sdk, i);
      const r = v.reading;
      const hint = !r ? (v.off ? 'The printer is off.' : v.note) : null;
      const data: CameraData = {
        name: v.name,
        model: v.model,
        kind: p.model.camera,
        hint: hint ?? (!pictures && r?.liveview === false ? LIVEVIEW_OFF : null),
        state: r?.state ?? null,
        percent: r?.percent ?? 0,
        minutesLeft: r?.minutesLeft ?? null,
      };
      if (pictures && !data.hint && options.signedOut === true) {
        const picture = await cameraOf(ctx.sdk, p)
          .picture()
          .catch(() => null);
        if (picture) data.picture = picture;
      }
      return data;
    },
  },

  videos: {
    camera(options, ctx) {
      // A public board needs no sign-in: whoever has the address would look into the house.
      if (!ctx.actor && options.signedOut !== true) {
        throw new BambuError('Sign in to see this camera.');
      }
      const i = theOne(ctx);
      const p = printerOf(i.config, i.secrets);
      if (p.model.camera !== 'video') {
        throw new BambuError(`The ${p.model.name} sends pictures, not video.`);
      }
      return videoOf(p);
    },
  },

  mock: {
    widgets: {
      printers: (): PrintersData => ({ printers: mockPrinters() }),
      camera: (): CameraData => ({
        name: 'Workshop',
        model: 'X1 Carbon',
        kind: 'video',
        hint: null,
        state: 'printing',
        percent: 64,
        minutesLeft: 83,
      }),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function mockPrinters(): PrinterView[] {
  const spool = (color: string, material: string, left: number | null, active = false) => ({
    color,
    material,
    left,
    active,
  });
  return [
    {
      id: 1,
      name: 'Workshop',
      model: 'X1 Carbon',
      off: false,
      note: null,
      endedAt: null,
      reading: {
        state: 'printing',
        stage: null,
        byChoice: false,
        job: 'Desk cable clip x6',
        percent: 64,
        minutesLeft: 83,
        layer: 112,
        layers: 175,
        nozzles: [{ now: 220, target: 220 }],
        bed: { now: 55, target: 55 },
        chamber: { now: 38, target: null },
        speed: null,
        units: [
          {
            name: 'AMS A',
            humidity: 24,
            dryness: 4,
            spools: [
              spool('#ff6a13', 'PLA Basic', 71, true),
              spool('#1a1a1a', 'PETG HF', 38),
              spool('#f5f5f5', 'PLA Matte', 92),
              { color: null, material: null, left: null, active: false },
            ],
          },
        ],
        troubles: [],
        liveview: true,
      },
    },
  ];
}
