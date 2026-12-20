import { X509Certificate, createPrivateKey } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSelfSigned, describe as describeCert, loadOrCreateCert } from './cert.js';

describe('agent certificate', () => {
  it('builds a valid self-signed ECDSA certificate', () => {
    const { key, cert } = createSelfSigned(new Date('2026-06-01T00:00:00Z'));
    const x = new X509Certificate(cert);
    expect(x.subject).toContain('CN=Colony agent gateway');
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.checkPrivateKey(createPrivateKey(key))).toBe(true);
    expect(x.ca).toBe(false);
    expect(new Date(x.validTo).getUTCFullYear()).toBe(2046);
    expect(x.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
  });

  it('never starts the serial with a zero byte (DER would need it shortened)', () => {
    for (let i = 0; i < 40; i++) {
      const serial = new X509Certificate(createSelfSigned().cert).serialNumber;
      expect(serial).toMatch(/^[4-7][0-9A-F]{31}$/);
    }
  });

  it('uses GeneralizedTime past 2049', () => {
    const { cert } = createSelfSigned(new Date('2040-01-01T00:00:00Z'));
    expect(new Date(new X509Certificate(cert).validTo).getUTCFullYear()).toBe(2060);
  });

  it('is created once and reused, with a private key only the owner can read', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'colony-cert-'));
    const a = await loadOrCreateCert(dir);
    const b = await loadOrCreateCert(dir);
    expect(b.fingerprint).toBe(a.fingerprint);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.spkiPin).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect((await stat(path.join(dir, 'certs', 'agent.key'))).mode & 0o777).toBe(0o600);
    expect(
      describeCert(a.key, await readFile(path.join(dir, 'certs', 'agent.crt'), 'utf8')),
    ).toEqual(a);
  });

  it('refuses to replace a certificate it cannot use, since agents pin it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'colony-cert-'));
    const a = await loadOrCreateCert(dir);
    const crt = path.join(dir, 'certs', 'agent.crt');
    const key = path.join(dir, 'certs', 'agent.key');

    // Damaged certificate.
    await writeFile(crt, 'not a certificate');
    await expect(loadOrCreateCert(dir)).rejects.toThrow(/can't be used/);
    expect(await readFile(crt, 'utf8')).toBe('not a certificate');
    expect(await readFile(key, 'utf8')).toBe(a.key);

    // A key that belongs to another certificate.
    await writeFile(crt, a.cert);
    await writeFile(key, createSelfSigned().key);
    await expect(loadOrCreateCert(dir)).rejects.toThrow(/does not belong/);

    // The key is gone.
    await rm(key);
    await expect(loadOrCreateCert(dir)).rejects.toThrow(/key .* is missing/);
    expect(await readFile(crt, 'utf8')).toBe(a.cert);

    // Unreadable for another reason than not existing.
    await rm(crt);
    await mkdir(crt);
    await expect(loadOrCreateCert(dir)).rejects.toThrow(/can't read/);

    // Back in place: the same certificate as before.
    await rm(crt, { recursive: true });
    await writeFile(crt, a.cert);
    await writeFile(key, a.key);
    expect((await loadOrCreateCert(dir)).fingerprint).toBe(a.fingerprint);
  });

  it('finishes a first run that stopped between the key and the certificate', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'colony-cert-'));
    await mkdir(path.join(dir, 'certs'));
    await writeFile(path.join(dir, 'certs', 'agent.key'), createSelfSigned().key);
    const a = await loadOrCreateCert(dir);
    expect((await loadOrCreateCert(dir)).fingerprint).toBe(a.fingerprint);
  });
});
