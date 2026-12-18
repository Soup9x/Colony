import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { makePackage, testManifest } from '../test/packages.js';
import { PackageError, readPackage, sha256Hex } from './package.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PackageError) return e.code;
    throw e;
  }
  return 'ok';
};

describe('readPackage', () => {
  it('reads a minimal valid package', () => {
    const zip = makePackage();
    const pkg = readPackage(zip);
    expect(pkg.manifest.id).toBe('hello');
    expect(pkg.sha256).toBe(sha256Hex(zip));
    expect([...pkg.files.keys()].sort()).toEqual(['backend.js', 'manifest.json']);
  });

  it('accepts a full package with migrations, assets, widgets and pages', () => {
    const m = testManifest({
      icon: 'icon.svg',
      permissions: { network: ['api.example.com', '*.lan', 'nas.local:8443', 'integration'] },
      requires: { core: '>=1.0.0', modules: { docker: '^1' } },
      widgets: [
        { id: 'counter', name: 'Counter', element: 'colony-hello-counter', sizes: ['1x1', '2x2'] },
      ],
      pages: [{ id: 'main', title: 'Hello', element: 'colony-hello-page', nav: true }],
      events: [{ type: 'greeting.sent' }],
      actions: [{ id: 'wave', name: 'Wave', target: 'none', confirm: true }],
    });
    const pkg = readPackage(
      makePackage(m, {
        'frontend.js': 'export function register() {}',
        'icon.svg': '<svg/>',
        'README.md': '# Hello',
        'migrations/001_init.sql': 'create table t (id int);',
        'migrations/002_more.sql': 'alter table t add column x int;',
        'assets/img/logo.png': new Uint8Array([1, 2, 3]),
      }),
    );
    expect(pkg.migrations).toEqual(['001_init.sql', '002_more.sql']);
  });

  it('verifies the checksum', () => {
    const zip = makePackage();
    expect(code(() => readPackage(zip, { expectedSha256: sha256Hex(zip) }))).toBe('ok');
    expect(code(() => readPackage(zip, { expectedSha256: 'a'.repeat(64) }))).toBe(
      'checksum_mismatch',
    );
  });

  it('rejects garbage, missing files and unknown files', () => {
    expect(code(() => readPackage(strToU8('not a zip')))).toBe('invalid_zip');
    expect(code(() => readPackage(zipSync({ 'manifest.json': strToU8('{}') })))).toBe(
      'missing_file',
    );
    expect(code(() => readPackage(makePackage(undefined, { 'run.sh': 'rm -rf /' })))).toBe(
      'unexpected_file',
    );
    expect(code(() => readPackage(makePackage(undefined, { 'node_modules/x/index.js': '' })))).toBe(
      'unexpected_file',
    );
  });

  it('rejects path traversal', () => {
    for (const name of [
      '../evil.js',
      'assets/../../evil',
      '/etc/passwd',
      'assets\\..\\x',
      'assets//x',
    ]) {
      expect(code(() => readPackage(makePackage(undefined, { [name]: 'x' })))).toMatch(
        /bad_path|unexpected_file/,
      );
    }
  });

  it('rejects zip bombs before inflating them', () => {
    // 30 MB of zeros compresses to ~30 KB.
    const zip = makePackage(undefined, { 'assets/big.bin': new Uint8Array(30 * 1024 * 1024) });
    expect(zip.byteLength).toBeLessThan(1024 * 1024);
    expect(code(() => readPackage(zip))).toBe('too_large');
  });

  it('validates the manifest', () => {
    const bad = (over: object) =>
      code(() => readPackage(makePackage({ ...testManifest(), ...over })));
    expect(bad({ id: 'Hello' })).toBe('invalid_manifest');
    expect(bad({ id: 'a' })).toBe('invalid_manifest');
    expect(bad({ version: '1.0' })).toBe('invalid_manifest');
    expect(bad({ extra: true })).toBe('invalid_manifest');
    expect(bad({ permissions: { network: ['http://x.com'] } })).toBe('invalid_manifest');
    expect(bad({ colonyApi: 2 })).toBe('unsupported_api');
    expect(bad({ requires: { core: 'banana' } })).toBe('invalid_manifest');
    expect(bad({ events: [{ type: 'status.changed' }] })).toBe('invalid_manifest');
    expect(code(() => readPackage(makePackage('nope' as unknown)))).toBe('invalid_manifest');
  });

  it('requires element names to use the module prefix and be unique', () => {
    const widget = { id: 'w', name: 'W', element: 'colony-other-w', sizes: ['1x1'] };
    const m = testManifest({ widgets: [widget] });
    expect(code(() => readPackage(makePackage(m, { 'frontend.js': '' })))).toBe('invalid_manifest');
    const dup = testManifest({
      widgets: [
        { ...widget, element: 'colony-hello-w' },
        { ...widget, element: 'colony-hello-w' },
      ],
    });
    expect(code(() => readPackage(makePackage(dup, { 'frontend.js': '' })))).toBe(
      'invalid_manifest',
    );
  });

  it('requires frontend.js for widgets, the declared icon, and gapless migrations', () => {
    const w = testManifest({
      widgets: [{ id: 'w', name: 'W', element: 'colony-hello-w', sizes: ['1x1'] }],
    });
    expect(code(() => readPackage(makePackage(w)))).toBe('missing_file');
    expect(code(() => readPackage(makePackage(testManifest({ icon: 'icon.svg' }))))).toBe(
      'missing_file',
    );
    expect(code(() => readPackage(makePackage(undefined, { 'migrations/002_x.sql': '' })))).toBe(
      'invalid_manifest',
    );
  });
});
