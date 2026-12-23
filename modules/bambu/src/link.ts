import type { Json, Sdk, TlsConnection, TlsTarget } from '@colony/sdk';
import { merge, modelOf, read, type Model, type Reading, type Report } from './bambu.ts';
import { BAMBU_CA } from './certs.ts';
import * as mqtt from './mqtt.ts';

/**
 * The connection to one printer. It stays open while boards or Colony's own checks ask for the
 * printer (those come every five minutes), so that a finished print is noticed with no board open,
 * and because a printer only serves a few connections and answers a full report slowly. Colony
 * asks for the report and listens; it never sends anything that changes the printer.
 */
const MQTT_PORT = 8883;
const KEEP_ALIVE_SEC = 60;
/** Dropped when nobody asked for this long. */
const UNUSED_MS = 11 * 60_000;
/** A printer that is off is tried again this often; one that refused the code less. */
const RETRY_MS = 25_000;
const REFUSED_MS = 5 * 60_000;
/** Said nothing, not even to a ping. */
const SILENT_MS = 100_000;

export type Why = 'off' | 'refused' | 'certificate' | 'serial' | 'denied';

export class BambuError extends Error {
  constructor(
    message: string,
    readonly why: Why = 'off',
  ) {
    super(message);
  }
}

export interface Printer {
  host: string;
  serial: string;
  code: string;
  caCert: string | null;
  model: Model;
}

const field = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function printerOf(config: Record<string, Json>, secrets: Record<string, string>): Printer {
  const serial = field(config.serial).toUpperCase();
  return {
    host: field(config.host).toLowerCase(),
    serial,
    code: field(secrets.accessCode),
    caCert: field(config.caCert) || null,
    model: modelOf(serial),
  };
}

/** Where a port of the printer is, and what proves that it is this printer. */
export const target = (p: Printer, port: number): TlsTarget => ({
  host: p.host,
  port,
  serverName: p.serial,
  caCert: p.caCert ? `${BAMBU_CA}\n${p.caCert}` : BAMBU_CA,
  ...(p.model.tls12 ? { maxVersion: 'TLSv1.2' as const } : {}),
});

/** What went wrong while connecting, for people. */
export function explain(err: unknown, p: Printer): BambuError {
  if (err instanceof BambuError) return err;
  const code = (err as { code?: string }).code;
  if (code === 'ERR_CERTIFICATE_NAME')
    return new BambuError(
      `The printer at ${p.host} has another serial number than ${p.serial}. Check both.`,
      'serial',
    );
  if (code === 'ERR_CERTIFICATE')
    return new BambuError(
      `Colony doesn't know who signed the certificate of ${p.host}. If that is your printer, add its certificate to the integration, as the module's README describes.`,
      'certificate',
    );
  if (code === 'ERR_PERMISSION') return new BambuError((err as Error).message, 'denied');
  return new BambuError(`${p.host} doesn't answer. The printer may be off.`);
}

export class Link {
  /** The merged report; kept when the connection is lost. */
  private report: Report | null = null;
  private connection: TlsConnection | null = null;
  private connecting: Promise<void> | null = null;
  private error: BambuError | null = null;
  private triedAt = -Infinity;
  private heardAt = 0;
  private usedAt = 0;
  private waiting: (() => void)[] = [];

  constructor(
    private readonly sdk: Sdk,
    readonly printer: Printer,
    /** After each report. */
    private readonly onReading: (r: Reading) => void,
  ) {}

  /** The printer's state; waits for the first report. Throws when it can't be reached. */
  async reading(waitMs = 6_000): Promise<Reading> {
    this.usedAt = Date.now();
    if (!this.connection || !this.report) {
      this.open();
      await this.settled(waitMs);
    }
    if (!this.connection || !this.report) {
      throw (
        this.error ??
        new BambuError(
          this.connection
            ? `${this.printer.host} let Colony in, but doesn't report anything yet.`
            : `${this.printer.host} doesn't answer. The printer may be off.`,
        )
      );
    }
    return read(this.report, this.printer.model, this.printer.serial);
  }

  /** Try again now, however short ago the last time was: someone asked for it. */
  again(): Promise<Reading> {
    if (!this.connection && !this.connecting) {
      this.error = null;
      this.triedAt = -Infinity;
    }
    return this.reading(8_000);
  }

  /** Every half minute: stay alive, notice silence, come back. False when nobody needs it. */
  tick(): boolean {
    const now = Date.now();
    if (now - this.usedAt > UNUSED_MS) {
      this.stop();
      return false;
    }
    if (this.connection) {
      if (now - this.heardAt > SILENT_MS) {
        this.connection.close();
        this.lost(null);
      } else this.connection.write(mqtt.PING);
    } else this.open();
    return true;
  }

  stop() {
    this.connection?.write(mqtt.DISCONNECT);
    this.connection?.close();
    this.connection = null;
    this.wake();
  }

  private wake() {
    for (const w of this.waiting.splice(0)) w();
  }

  /** Until there is a report or an error, or it takes too long. */
  private settled(ms: number): Promise<void> {
    if (!this.connecting && !this.connection) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.waiting.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private lost(err: unknown) {
    this.connection = null;
    // One who was let in and is then cut off: the printer was turned off.
    this.error = explain(err ?? new Error('closed'), this.printer);
    this.wake();
  }

  private open() {
    const pause = this.error && this.error.why !== 'off' ? REFUSED_MS : RETRY_MS;
    if (this.connection || this.connecting || Date.now() - this.triedAt < pause) return;
    this.triedAt = Date.now();
    this.connecting = this.connect()
      .catch((err: unknown) => this.lost(err))
      .finally(() => (this.connecting = null));
  }

  private async connect() {
    const { printer: p, sdk } = this;
    const reader = new mqtt.PacketReader();
    let mine: TlsConnection | null = null;
    const fail = (err: unknown) => {
      mine?.close();
      if (this.connection === mine) this.lost(err);
    };
    mine = await sdk.tls.connect(target(p, MQTT_PORT), {
      data: (chunk) => {
        if (!mine || this.connection !== mine) return;
        this.heardAt = Date.now();
        try {
          for (const packet of reader.push(chunk)) this.packet(packet, mine);
        } catch (err) {
          fail(err);
        }
      },
      close: fail,
    });
    this.connection = mine;
    this.heardAt = Date.now();
    this.error = null;
    const id = `colony-${Math.random().toString(36).slice(2, 10)}`;
    mine.write(mqtt.connect(id, 'bblp', p.code, KEEP_ALIVE_SEC));
  }

  private packet(packet: mqtt.Packet, to: TlsConnection) {
    const { serial, host } = this.printer;
    if (packet.type === 'connack') {
      if (packet.code !== 0) {
        throw new BambuError(
          `${host} refused the access code. The printer shows the current one in its settings; it changes when you turn LAN Only mode on or off.`,
          'refused',
        );
      }
      to.write(mqtt.subscribe(`device/${serial}/report`));
    } else if (packet.type === 'suback') {
      if (packet.code >= 0x80) throw new BambuError(`${host} doesn't let Colony read.`, 'refused');
      // Once per connection: asking often slows the smaller printers down.
      const ask = { pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } };
      to.write(mqtt.publish(`device/${serial}/request`, JSON.stringify(ask)));
    } else if (packet.type === 'publish') this.message(packet.payload);
  }

  private message(payload: Buffer) {
    let print: unknown;
    try {
      print = (JSON.parse(payload.toString('utf8')) as Report | null)?.print;
    } catch {
      return;
    }
    if (!print || typeof print !== 'object' || Array.isArray(print)) return;
    const report = print as Report;
    // Answers to other programs' commands repeat fields of the command.
    if (report.command !== undefined && report.command !== 'push_status') return;
    this.report = merge(this.report ?? {}, report);
    // The first pieces may come before the full report.
    if (typeof this.report.gcode_state !== 'string') return;
    this.onReading(read(this.report, this.printer.model, this.printer.serial));
    this.wake();
  }
}
