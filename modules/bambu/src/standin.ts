import type { TlsTarget } from '@colony/sdk';
import type { FakeTlsHandler } from '@colony/sdk/testing';
import type { Report } from './bambu.ts';

/** A pretend printer for the tests: its MQTT server on port 8883 and its picture camera on 6000. */
export const CODE = '12345678';

/** The start of what a P1S reports in the middle of a print. */
export const PRINTING: Report = {
  command: 'push_status',
  gcode_state: 'RUNNING',
  stg_cur: 0,
  subtask_name: 'Cable clip',
  gcode_file: '/data/Metadata/plate_1.gcode',
  mc_percent: 42,
  mc_remaining_time: 83,
  layer_num: 50,
  total_layer_num: 120,
  nozzle_temper: 219.8,
  nozzle_target_temper: 220,
  bed_temper: 54.9,
  bed_target_temper: 55,
  chamber_temper: 5,
  spd_lvl: 2,
  print_error: 0,
  hms: [],
  ams: {
    tray_now: '1',
    ams: [
      {
        id: '0',
        humidity: '4',
        humidity_raw: '24',
        tray: [
          { id: '0', tray_type: 'PETG', tray_color: '1A1A1AFF', remain: 38, tray_sub_brands: '' },
          {
            id: '1',
            tray_type: 'PLA',
            tray_color: 'FF6A13FF',
            remain: 71,
            tray_sub_brands: 'PLA Basic',
          },
          { id: '2' },
          { id: '3', tray_type: 'TPU', tray_color: '00000000', remain: -1 },
        ],
      },
    ],
  },
  vt_tray: { id: '254', tray_type: '', tray_color: '00000000' },
  ipcam: { timelapse: 'disable' },
};

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
export const picture = (jpeg = JPEG) => {
  const head = Buffer.alloc(16);
  head.writeUInt32LE(jpeg.length);
  return Buffer.concat([head, jpeg]);
};

export function publishPacket(topic: string, message: unknown): Buffer {
  const t = Buffer.from(topic);
  const body = Buffer.concat([
    Buffer.from([t.length >> 8, t.length & 255]),
    t,
    Buffer.from(JSON.stringify(message)),
  ]);
  const length: number[] = [];
  for (let n = body.length; ;) {
    const byte = n % 128;
    n = Math.floor(n / 128);
    length.push(n ? byte | 0x80 : byte);
    if (!n) break;
  }
  return Buffer.concat([Buffer.from([0x30, ...length]), body]);
}

export function standIn(serial: string) {
  const targets: TlsTarget[] = [];
  const written: Buffer[] = [];
  let send: ((d: Uint8Array) => void) | null = null;
  let cut: (() => void) | null = null;
  const printer = {
    targets,
    written,
    report: PRINTING as Report,
    /** Throw this instead of answering. */
    refuse: null as (Error & { code?: string }) | null,
    code: CODE,
    pictures: true,
    open: 0,
    /** Say something without being asked. */
    say(print: Report) {
      send?.(publishPacket(`device/${serial}/report`, { print }));
    },
    turnOff() {
      printer.refuse = Object.assign(new Error('EHOSTUNREACH'), { code: 'ERR_TLS' });
      cut?.();
    },
    handler: ((target, to) => {
      targets.push(target);
      if (printer.refuse) throw printer.refuse;
      printer.open++;
      const close = () => void printer.open--;
      if (target.port === 6000) {
        return {
          close,
          data(d) {
            const b = Buffer.from(d);
            const code = b.toString('ascii', 48, 80).replace(/\0+$/, '');
            const user = b.toString('ascii', 16, 48).replace(/\0+$/, '');
            if (b.length !== 80 || user !== 'bblp' || code !== printer.code) return to.end();
            if (!printer.pictures) return;
            // Cut in the middle of the header, and of the picture.
            const p = picture();
            to.send(p.subarray(0, 7));
            to.send(p.subarray(7, 20));
            to.send(p.subarray(20));
          },
        };
      }
      send = (d) => to.send(d);
      cut = () => {
        close();
        to.end();
      };
      return {
        close,
        data(d) {
          const b = Buffer.from(d);
          written.push(b);
          if (b[0] === 0x10) {
            const good = b.includes(`\0\x04bblp\0\x08${printer.code}`);
            to.send(Buffer.from([0x20, 2, 0, good ? 0 : 5]));
          } else if (b[0] === 0x82) to.send(Buffer.from([0x90, 3, 0, 1, 0]));
          else if (b[0] === 0xc0) to.send(Buffer.from([0xd0, 0]));
          else if (b[0] === 0x30 && b.includes('"pushall"')) {
            // Others' commands are answered on the same topic; a report comes in pieces.
            printer.say({ command: 'pause', gcode_state: 'PAUSE' });
            const all = publishPacket(`device/${serial}/report`, { print: printer.report });
            to.send(all.subarray(0, 3));
            to.send(all.subarray(3));
          }
        },
      };
    }) satisfies FakeTlsHandler,
  };
  return printer;
}
