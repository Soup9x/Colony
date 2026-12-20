import { createHash, generateKeyPairSync, sign, X509Certificate, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Colony's own certificate for the agent endpoint (ARCHITECTURE §8.1). Generated once into
 * `<data>/certs`. Agents pin its SHA-256, so the name, dates and chain don't matter to them;
 * it just has to be a valid X.509 certificate for the TLS server.
 *
 * Node can generate the ECDSA P-256 key and sign, but not build a certificate, so the
 * certificate's DER is assembled here (about 80 lines instead of a PKI library).
 */

export interface AgentCert {
  key: string;
  cert: string;
  /** SHA-256 of the certificate DER, lowercase hex: what agents pin. */
  fingerprint: string;
  /** Base64 SHA-256 of the public key (SPKI): curl's --pinnedpubkey form. */
  spkiPin: string;
}

const CERT_FILE = 'agent.crt';
const KEY_FILE = 'agent.key';

export async function loadOrCreateCert(dataDir: string, now = new Date()): Promise<AgentCert> {
  const dir = path.join(dataDir, 'certs');
  try {
    const [key, cert] = await Promise.all([
      readFile(path.join(dir, KEY_FILE), 'utf8'),
      readFile(path.join(dir, CERT_FILE), 'utf8'),
    ]);
    return describe(key, cert);
  } catch {
    // Missing or unreadable: make a new one below.
  }
  const { key, cert } = createSelfSigned(now);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeAtomic(path.join(dir, KEY_FILE), key, 0o600);
  await writeAtomic(path.join(dir, CERT_FILE), cert, 0o644);
  return describe(key, cert);
}

async function writeAtomic(file: string, data: string, mode: number) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, data, { mode });
  await chmod(tmp, mode);
  await rename(tmp, file);
}

export function describe(key: string, cert: string): AgentCert {
  const x = new X509Certificate(cert);
  const spki = x.publicKey.export({ type: 'spki', format: 'der' });
  return {
    key,
    cert,
    fingerprint: x.fingerprint256.replaceAll(':', '').toLowerCase(),
    spkiPin: createHash('sha256').update(spki).digest('base64'),
  };
}

/** A self-signed ECDSA P-256 certificate valid for 20 years. */
export function createSelfSigned(now = new Date()): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const notBefore = new Date(now.getTime() - 24 * 3600_000);
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + 20);

  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const name = seq(set(seq(oid('2.5.4.3'), utf8('Colony agent gateway'))));
  const serial = randomBytes(16);
  // Positive, and never a leading zero byte: DER wants the shortest form, and a serial
  // starting 00 followed by a byte under 0x80 made a certificate Node refused to load.
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const tbs = seq(
    tag(0xa0, int(Buffer.from([2]))), // v3
    int(serial),
    ecdsaSha256,
    name,
    seq(time(notBefore), time(notAfter)),
    name,
    spki,
    tag(
      0xa3,
      seq(
        // basicConstraints: not a CA.
        seq(oid('2.5.29.19'), bool(true), octets(seq())),
        // keyUsage: digitalSignature.
        seq(oid('2.5.29.15'), bool(true), octets(tlv(0x03, Buffer.from([0x07, 0x80])))),
        // extKeyUsage: serverAuth.
        seq(oid('2.5.29.37'), octets(seq(oid('1.3.6.1.5.5.7.3.1')))),
      ),
    ),
  );
  const signature = sign('sha256', tbs, privateKey); // DER-encoded ECDSA signature
  const der = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: pem('CERTIFICATE', der),
  };
}

// ---- minimal DER ----------------------------------------------------------------------

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(t: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([t]), len(body.length), body]);
}
const tag = (t: number, ...parts: Buffer[]) => tlv(t, Buffer.concat(parts));
const seq = (...parts: Buffer[]) => tag(0x30, ...parts);
const set = (...parts: Buffer[]) => tag(0x31, ...parts);
const octets = (b: Buffer) => tlv(0x04, b);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
function int(b: Buffer): Buffer {
  return tlv(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}
function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number) as [number, number, ...number[]];
  const out = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
/** UTCTime before 2050, GeneralizedTime after (RFC 5280 §4.1.2.5). */
function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(iso.slice(2)))
    : tlv(0x18, Buffer.from(iso));
}
function pem(label: string, der: Buffer): string {
  const b64 = der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}
