import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, { forget, type CameraData, type PrintersData } from './backend.ts';
import { merge, modelOf, read, type Report } from './bambu.ts';
import { PictureReader } from './camera.ts';
import { BAMBU_CA } from './certs.ts';
import { PacketReader } from './mqtt.ts';
import { CODE, JPEG, picture, PRINTING, publishPacket, standIn } from './standin.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const P1S = '01P00A000000001';
const X1C = '00M00A000000001';

const integration = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'bambu.printer',
  name: 'Workshop',
  config: { host: 'printer.lan', serial: P1S },
  secrets: { accessCode: CODE },
  ...over,
});

async function setup(serial = P1S) {
  const printer = standIn(serial);
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: ['printer.lan'],
    tls: printer.handler,
  });
  await core.start();
  const i = integration({ config: { host: 'printer.lan', serial } });
  return {
    printer,
    core,
    i,
    card: async () => ((await core.widget('printers', {}, i)) as PrintersData).printers[0]!,
    camera: async (options = {}) => (await core.widget('camera', options, i)) as CameraData,
    test: (code = CODE, host = 'printer.lan') =>
      core.integrationTest('printer', { host, serial }, { accessCode: code }),
  };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(forget);
afterEach(() => void vi.useRealTimers());

describe('what a printer reports', () => {
  const p1s = modelOf(P1S);
  const from = (r: Report, model = p1s) => read(merge(PRINTING, r), model, P1S);

  it('a print', () => {
    expect(from({})).toEqual({
      state: 'printing',
      stage: null,
      byChoice: false,
      job: 'Cable clip',
      percent: 42,
      minutesLeft: 83,
      layer: 50,
      layers: 120,
      nozzles: [{ now: 220, target: 220 }],
      bed: { now: 55, target: 55 },
      // It has no thermometer there; the 5 means nothing.
      chamber: null,
      speed: null,
      units: [
        {
          name: 'AMS A',
          humidity: 24,
          dryness: 4,
          spools: [
            { color: '#1a1a1a', material: 'PETG', left: 38, active: false },
            { color: '#ff6a13', material: 'PLA Basic', left: 71, active: true },
            { color: null, material: null, left: null, active: false },
            { color: null, material: 'TPU', left: null, active: false },
          ],
        },
      ],
      troubles: [],
      liveview: null,
    });
  });

  it('why it stopped', () => {
    expect(from({ gcode_state: 'PAUSE', stg_cur: 6 })).toMatchObject({
      state: 'paused',
      stage: 'Filament ran out',
      byChoice: false,
    });
    expect(from({ gcode_state: 'PAUSE', stg_cur: 16 }).byChoice).toBe(true);
    expect(from({ gcode_state: 'FAILED' }).state).toBe('failed');
    expect(from({ gcode_state: 'FAILED', print_error: 50348044 }).state).toBe('canceled');
    expect(from({ gcode_state: 'FINISH', mc_percent: 99 })).toMatchObject({
      state: 'finished',
      percent: 100,
      minutesLeft: null,
    });
    expect(from({ gcode_state: 'SOMETHING_NEW' }).state).toBe('unknown');
  });

  it('problems, with where Bambu explains them', () => {
    const { troubles } = from({
      hms: [
        { attr: 0x07002000, code: 0x00030001 },
        { attr: 0x03000100, code: 0x00010003 },
      ],
    });
    expect(troubles).toEqual([
      expect.objectContaining({
        code: '0300-0100-0001-0003',
        severity: 'critical',
        part: 'Motion and heating',
        url: 'https://e.bambulab.com/index.php?e=0300010000010003&d=01P&s=device_hms&lang=en',
      }),
      expect.objectContaining({ code: '0700-2000-0003-0001', severity: 'info', part: 'AMS' }),
    ]);
  });

  it('a printer with two nozzles, which packs its numbers', () => {
    const h2d = modelOf('09400A000000001');
    expect(h2d).toMatchObject({ name: 'H2D', camera: 'video' });
    const r = from(
      {
        device: {
          extruder: {
            state: 0x12,
            info: [
              { id: 1, temp: (250 << 16) | 249, snow: 0x0003 },
              { id: 0, temp: 40, snow: 0xffff },
            ],
          },
          ctc: { info: { temp: (45 << 16) | 44 } },
        },
        ipcam: { rtsp_url: 'rtsps://192.168.1.60/streaming/live/1' },
      },
      h2d,
    );
    expect(r.nozzles).toEqual([
      { now: 40, target: null },
      { now: 249, target: 250 },
    ]);
    expect(r.chamber).toEqual({ now: 44, target: 45 });
    expect(r.units[0]!.spools.map((s) => s.active)).toEqual([false, false, false, true]);
    expect(r.liveview).toBe(true);
    expect(from({ ipcam: { rtsp_url: 'disable' } }, h2d).liveview).toBe(false);
  });

  it('the spool outside, and an AMS HT', () => {
    const r = from({
      ams: { tray_now: '254', ams: [{ id: '128', humidity: '5', tray: [{ id: '0' }] }] },
      vt_tray: { id: '255', tray_type: 'ASA', tray_color: 'FFFFFFFF' },
    });
    expect(r.units).toEqual([
      expect.objectContaining({ name: 'AMS HT A', humidity: null, dryness: 5 }),
      expect.objectContaining({
        name: 'External spool',
        spools: [{ color: '#ffffff', material: 'ASA', left: null, active: true }],
      }),
    ]);
  });

  it('nothing at all, or nonsense', () => {
    expect(read({}, p1s, P1S)).toMatchObject({ state: 'unknown', units: [], bed: null });
    const odd = { ams: 7, hms: [null, {}], device: 'x', mc_percent: 'many', vt_tray: [] };
    expect(read(odd as Report, p1s, P1S)).toMatchObject({ percent: 0, troubles: [] });
    expect(modelOf('ZZZ').name).toBe('Bambu Lab printer');
  });
});

describe('pieces cut anywhere', () => {
  it('MQTT', () => {
    const long = { print: { text: 'x'.repeat(20_000) } };
    const all = Buffer.concat([
      Buffer.from([0x20, 2, 0, 0]),
      publishPacket('t/1', long),
      Buffer.from([0xd0, 0]),
    ]);
    for (const step of [1, 7, 4096, all.length]) {
      const reader = new PacketReader();
      const got = [];
      for (let i = 0; i < all.length; i += step)
        got.push(...reader.push(all.subarray(i, i + step)));
      expect(got.map((p) => p.type)).toEqual(['connack', 'publish', 'pingresp']);
      expect(got[1]!.topic).toBe('t/1');
      expect(JSON.parse(got[1]!.payload.toString())).toEqual(long);
    }
    expect(() =>
      new PacketReader().push(Buffer.from('\x30\xff\xff\xff\xff\xff', 'latin1')),
    ).toThrow(/not MQTT/);
  });

  it('pictures', () => {
    const other = Buffer.concat([JPEG, JPEG]);
    const all = Buffer.concat([picture(), picture(other)]);
    const reader = new PictureReader();
    const got = [];
    for (const b of all) {
      const p = reader.push(Buffer.from([b]));
      if (p) got.push(Buffer.from(p));
    }
    expect(got).toEqual([JPEG, other]);
    expect(new PictureReader().push(all)).toEqual(other);
    expect(() => new PictureReader().push(picture(Buffer.from('<svg onload=x>')))).toThrow();
    expect(() => new PictureReader().push(Buffer.alloc(16, 255))).toThrow();
  });
});

describe('a printer', () => {
  it('is read over one connection, checked by its serial number, and never told to do anything', async () => {
    const { printer, card, core } = await setup();
    const [a, b] = await Promise.all([card(), card()]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ name: 'Workshop', model: 'P1S', off: false });
    expect(a.reading).toMatchObject({ state: 'printing', percent: 42 });
    expect(printer.targets).toEqual([
      { host: 'printer.lan', port: 8883, serverName: P1S, caCert: BAMBU_CA },
    ]);
    // A small printer sends only what changed.
    printer.say({ command: 'push_status', mc_percent: 43 });
    await settle();
    expect((await card()).reading).toMatchObject({ percent: 43, layer: 50 });
    await core.runSchedules();
    const kinds = printer.written.map((w) => w[0]);
    expect(kinds).toEqual([0x10, 0x82, 0x30, 0xc0]);
    expect(printer.written[2]!.toString()).toContain('"command":"pushall"');
  });

  it('that is off is nothing to worry about, once it has worked', async () => {
    const { printer, card, core, test, i } = await setup();
    printer.refuse = Object.assign(new Error('no'), { code: 'ERR_TLS' });
    expect(await test()).toMatchObject({ state: 'down', reason: expect.stringContaining('off') });
    printer.refuse = null;
    expect(await test()).toEqual({ state: 'up', reason: 'P1S: printing, 42% done.' });
    printer.turnOff();
    await settle();
    expect(await test()).toMatchObject({ state: 'unknown' });
    expect(await card()).toMatchObject({ off: true, reading: null });
    expect(await core.attention([i])).toEqual([]);
    // Another address never worked.
    expect(await test(CODE, 'printer-2.lan')).toMatchObject({ state: 'down' });
  });

  it('comes back by itself, and is let go when nobody asks', async () => {
    const { printer, card, core } = await setup();
    await card();
    printer.turnOff();
    await settle();
    printer.refuse = null;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30_000 });
    await core.runSchedules();
    await settle();
    expect((await card()).reading).toMatchObject({ percent: 42 });
    expect(printer.open).toBe(1);
    vi.setSystemTime(Date.now() + 12 * 60_000);
    await core.runSchedules();
    expect(printer.open).toBe(0);
  });

  it('that went quiet is connected again', async () => {
    const { printer, card, core } = await setup();
    await card();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 110_000 });
    await core.runSchedules();
    expect(printer.open).toBe(0);
    await core.runSchedules();
    await settle();
    expect(printer.open).toBe(1);
  });

  it('says what is wrong with its settings', async () => {
    const { printer, test, card } = await setup();
    const wrong = await test('87654321');
    expect(wrong).toMatchObject({ state: 'down' });
    expect(wrong.reason).toMatch(/refused the access code/);
    expect(wrong.reason).not.toContain('87654321');
    printer.refuse = Object.assign(new Error('x'), { code: 'ERR_CERTIFICATE_NAME' });
    expect((await test()).reason).toMatch(/another serial number/);
    printer.refuse = Object.assign(new Error('x'), { code: 'ERR_CERTIFICATE' });
    expect((await test()).reason).toMatch(/who signed the certificate/);
    // A board that keeps asking doesn't hammer it.
    const tries = printer.targets.length;
    expect((await card()).note).toMatch(/certificate/);
    await card();
    expect(printer.targets.length).toBe(tries);
  });

  it('tells Colony when a print ends or waits, not when someone paused it', async () => {
    const { printer, card, core, i } = await setup();
    await card();
    const say = async (r: Report) => {
      printer.say(r);
      await settle();
    };
    const events = () => core.published.splice(0).map((e) => [e.type, e.payload]);
    expect(events()).toEqual([]);
    await say({ gcode_state: 'PAUSE', stg_cur: 16 });
    expect(events()).toEqual([]);
    expect(await core.attention([i])).toEqual([]);
    await say({ gcode_state: 'RUNNING', stg_cur: 0 });
    await say({ gcode_state: 'PAUSE', stg_cur: 6 });
    expect(events()).toEqual([
      ['print.paused', { printer: 'Workshop', print: 'Cable clip', reason: 'Filament ran out' }],
    ]);
    expect(await core.attention([i])).toEqual([
      {
        key: '1:paused',
        title: 'Workshop is paused: filament ran out',
        severity: 'critical',
        detail: 'Cable clip',
      },
    ]);
    await say({ gcode_state: 'RUNNING', stg_cur: 0 });
    await say({ gcode_state: 'FINISH' });
    await say({ gcode_state: 'FINISH' });
    expect(events()).toEqual([['print.finished', { printer: 'Workshop', print: 'Cable clip' }]]);
    expect((await card()).endedAt).toMatch(/^20/);
    await say({ gcode_state: 'RUNNING' });
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
    await say({ gcode_state: 'FAILED' });
    expect(events()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events()).toEqual([['print.failed', { printer: 'Workshop', print: 'Cable clip' }]]);
    expect(await core.attention([i])).toEqual([
      expect.objectContaining({ title: 'A print failed on Workshop', severity: 'warning' }),
    ]);
    await say({ gcode_state: 'RUNNING' });
    await say({ gcode_state: 'FAILED' });
    await say({ print_error: 50348044 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events()).toEqual([]);
    expect(await core.attention([i])).toEqual([]);
  });
});

describe('the camera', () => {
  it('of an A1 or P1 sends pictures while someone looks', async () => {
    const { printer, camera, core, i } = await setup();
    expect(await camera()).toMatchObject({ kind: 'pictures', hint: null, percent: 42 });
    expect(printer.targets.map((t) => t.port)).toEqual([8883]);
    const expected = { picture: `data:image/jpeg;base64,${JPEG.toString('base64')}` };
    const load = () => core.widget('camera', {}, i, { picture: '1' });
    expect(await load()).toEqual(expected);
    expect(await load()).toEqual(expected);
    expect(printer.targets.map((t) => t.port)).toEqual([8883, 6000]);
    expect(printer.targets[1]).toMatchObject({ serverName: P1S, caCert: BAMBU_CA });
    await expect(core.video('camera', {}, i)).rejects.toThrow(/pictures, not video/);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 21_000 });
    await core.runSchedules();
    expect(printer.open).toBe(1);
  });

  it('is shown to signed-out visitors only when the widget allows it', async () => {
    const pictures = await setup();
    expect(await pictures.camera()).not.toHaveProperty('picture');
    expect((await pictures.camera({ signedOut: true })).picture).toMatch(/^data:image\/jpeg/);
    const video = await setup(X1C);
    const ask = (options: Record<string, boolean>, signedOut: boolean) =>
      video.core.video('camera', options, video.i, { signedOut });
    await expect(ask({}, true)).rejects.toThrow(/Sign in/);
    expect((await ask({ signedOut: true }, true)).url).toBe(
      'rtsps://printer.lan:322/streaming/live/1',
    );
  });

  it('of the others is live video, once it is turned on at the printer', async () => {
    const { printer, camera, core, i, test } = await setup(X1C);
    printer.report = { ...PRINTING, ipcam: { rtsp_url: 'disable' } };
    expect((await camera()).hint).toMatch(/LAN Only Liveview/);
    expect((await test()).reason).toMatch(/LAN Only Liveview/);
    printer.say({ ipcam: { rtsp_url: 'rtsps://192.168.1.60/streaming/live/1' } });
    await settle();
    expect(await camera()).toMatchObject({ kind: 'video', hint: null });
    expect(await core.video('camera', {}, i)).toEqual({
      url: 'rtsps://printer.lan:322/streaming/live/1',
      username: 'bblp',
      password: CODE,
      serverName: X1C,
      caCert: BAMBU_CA,
    });
  });

  it('that says nothing, or is of a printer that is off', async () => {
    const { printer, camera, core, i } = await setup();
    printer.code = 'changed!';
    await expect(core.widget('camera', {}, i, { picture: '1' })).rejects.toThrow(
      /ended the connection/,
    );
    printer.turnOff();
    expect((await camera()).hint).toMatch(/refused|off/);
  });
});

it('trusts Bambu Lab’s own authorities and nothing else', () => {
  const certs = BAMBU_CA.match(/-----BEGIN[\s\S]+?END CERTIFICATE-----/g)!.map(
    (c) => new X509Certificate(c),
  );
  expect(certs.map((c) => [/CN=(.*)/.exec(c.subject)![1], c.ca, c.subject === c.issuer])).toEqual([
    ['BBL CA', true, true],
    ['BBL CA2 RSA', true, true],
    ['BBL CA2 ECC', true, true],
  ]);
});
