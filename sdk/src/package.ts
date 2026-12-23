import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import semver from 'semver';
import { SDK_API_VERSION } from './index.ts';
import {
  OPTIONAL_PACKAGE_FILES,
  PACKAGE_DIRS,
  REQUIRED_PACKAGE_FILES,
  type Manifest,
} from './manifest.ts';

/**
 * Module packages: a zip with manifest.json, backend.js and optional frontend.js, icon,
 * docs, migrations/ and assets/. readPackage() is the only way a package gets into Colony,
 * whether it comes from the bundled registry, a remote registry or an upload.
 */

export const PACKAGE_LIMITS = {
  zipBytes: 20 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
  fileBytes: 20 * 1024 * 1024,
  entries: 500,
};

export type PackageErrorCode =
  | 'invalid_zip'
  | 'too_large'
  | 'bad_path'
  | 'missing_file'
  | 'unexpected_file'
  | 'invalid_manifest'
  | 'unsupported_api'
  | 'checksum_mismatch'
  | 'bad_signature';

export class PackageError extends Error {
  readonly code: PackageErrorCode;
  constructor(code: PackageErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ModulePackage {
  manifest: Manifest;
  /** Normalized relative path → contents. */
  files: Map<string, Uint8Array>;
  /** sha256 (hex) of the zip as received. */
  sha256: string;
  /** Migration file names in order (`001_init.sql`, ...). */
  migrations: string[];
}

const require = createRequire(import.meta.url);
// Same relative path from src/ (sources) and dist/ (build).
const manifestSchema = require('../schema/manifest.schema.json') as object;
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats.default(ajv);
const validateManifestSchema = ajv.compile<Manifest>(manifestSchema);

export const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const MIGRATION_NAME = /^migrations\/(\d{3})_[a-z0-9_]+\.sql$/;

/** Reject absolute paths, `..`, backslashes and anything outside the allowed layout. */
function checkPath(name: string): string | null {
  if (name.endsWith('/')) return null; // directory entry
  if (name.includes('\\') || name.includes('\0') || name.startsWith('/')) {
    throw new PackageError('bad_path', `Unsafe path in package: ${name}`);
  }
  const norm = posix.normalize(name);
  if (norm !== name || norm.split('/').some((p) => p === '..' || p === '.' || p === '')) {
    throw new PackageError('bad_path', `Unsafe path in package: ${name}`);
  }
  const allowed =
    (REQUIRED_PACKAGE_FILES as readonly string[]).includes(norm) ||
    OPTIONAL_PACKAGE_FILES.includes(norm) ||
    MIGRATION_NAME.test(norm) ||
    (norm.startsWith('assets/') && norm.length > 'assets/'.length);
  if (!allowed) {
    throw new PackageError(
      'unexpected_file',
      `Unexpected file "${norm}". Packages contain ${[...REQUIRED_PACKAGE_FILES, ...OPTIONAL_PACKAGE_FILES].join(', ')} and the folders ${PACKAGE_DIRS.join(', ')}.`,
    );
  }
  return norm;
}

/** Checks the schema can't express: element prefixes, unique ids, ranges, file references. */
export function validateManifest(input: unknown): Manifest {
  if (!validateManifestSchema(input)) {
    const errs = (validateManifestSchema.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}`);
    throw new PackageError('invalid_manifest', `manifest.json is invalid: ${errs.join('; ')}`);
  }
  const m = input;
  const problems: string[] = [];
  const prefix = `colony-${m.id}-`;
  for (const el of [...(m.widgets ?? []), ...(m.pages ?? []), ...(m.deviceSections ?? [])].map(
    (x) => x.element,
  )) {
    if (!el.startsWith(prefix)) problems.push(`element "${el}" must start with "${prefix}"`);
  }
  const unique = (what: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) problems.push(`duplicate ${what} "${id}"`);
      seen.add(id);
    }
  };
  unique(
    'widget id',
    (m.widgets ?? []).map((w) => w.id),
  );
  unique(
    'page id',
    (m.pages ?? []).map((p) => p.id),
  );
  unique(
    'device section id',
    (m.deviceSections ?? []).map((d) => d.id),
  );
  unique(
    'device column id',
    (m.deviceColumns ?? []).map((d) => d.id),
  );
  unique(
    'action id',
    (m.actions ?? []).map((a) => a.id),
  );
  for (const a of m.actions ?? []) {
    if (a.access === 'user' && a.target !== 'none')
      problems.push(`action "${a.id}": access "user" needs target "none"`);
  }
  unique(
    'job id',
    (m.jobs ?? []).map((j) => j.id),
  );
  unique(
    'event type',
    (m.events ?? []).map((e) => e.type),
  );
  unique(
    'element',
    [...(m.widgets ?? []), ...(m.pages ?? [])].map((x) => x.element),
  );
  for (const e of m.events ?? []) {
    const noun = e.type.split('.')[0];
    if (noun === 'status' || noun === 'module' || noun === 'core') {
      problems.push(`event type "${e.type}" uses a namespace reserved for the core`);
    }
  }
  if (m.requires?.core && !semver.validRange(m.requires.core)) {
    problems.push(`requires.core "${m.requires.core}" is not a valid version range`);
  }
  for (const [kind, map] of Object.entries({
    modules: m.requires?.modules,
    collectors: m.requires?.collectors,
  })) {
    for (const [id, range] of Object.entries(map ?? {})) {
      if (!semver.validRange(range))
        problems.push(`requires.${kind}.${id} "${range}" is not a valid range`);
      if (kind === 'modules' && id === m.id) problems.push('a module cannot require itself');
    }
  }
  if (problems.length) {
    throw new PackageError('invalid_manifest', `manifest.json is invalid: ${problems.join('; ')}`);
  }
  return m;
}

export interface ReadPackageOptions {
  /** sha256 from the registry, or the one the admin confirmed for an upload. */
  expectedSha256?: string;
}

export function readPackage(zip: Uint8Array, opts: ReadPackageOptions = {}): ModulePackage {
  if (zip.byteLength > PACKAGE_LIMITS.zipBytes) {
    throw new PackageError(
      'too_large',
      `Package is larger than ${PACKAGE_LIMITS.zipBytes / 1048576} MB.`,
    );
  }
  const sha256 = sha256Hex(zip);
  if (opts.expectedSha256 && opts.expectedSha256.toLowerCase() !== sha256) {
    throw new PackageError(
      'checksum_mismatch',
      `Checksum mismatch: expected ${opts.expectedSha256}, got ${sha256}. The download may be corrupt or tampered with.`,
    );
  }

  let entries = 0;
  let total = 0;
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(zip, {
      // Runs before inflating each entry, so oversized (zip bomb) entries are never expanded.
      filter: (f) => {
        entries += 1;
        total += f.originalSize;
        if (entries > PACKAGE_LIMITS.entries) {
          throw new PackageError(
            'too_large',
            `Package has more than ${PACKAGE_LIMITS.entries} files.`,
          );
        }
        if (f.originalSize > PACKAGE_LIMITS.fileBytes || total > PACKAGE_LIMITS.totalBytes) {
          throw new PackageError('too_large', 'Package contents are too large once unpacked.');
        }
        return !f.name.endsWith('/');
      },
    });
  } catch (err) {
    if (err instanceof PackageError) throw err;
    throw new PackageError('invalid_zip', 'Not a valid zip file.');
  }

  const files = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(raw)) {
    // Declared sizes can lie; check what was actually inflated too.
    if (data.byteLength > PACKAGE_LIMITS.fileBytes) {
      throw new PackageError('too_large', 'Package contents are too large once unpacked.');
    }
    const norm = checkPath(name);
    if (norm) files.set(norm, data);
  }
  for (const f of REQUIRED_PACKAGE_FILES) {
    if (!files.has(f)) throw new PackageError('missing_file', `Package is missing ${f}.`);
  }

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get('manifest.json')));
  } catch {
    throw new PackageError('invalid_manifest', 'manifest.json is not valid JSON.');
  }
  if (
    json &&
    typeof json === 'object' &&
    'colonyApi' in json &&
    json.colonyApi !== SDK_API_VERSION
  ) {
    throw new PackageError(
      'unsupported_api',
      `This module targets colonyApi ${String(json.colonyApi)}; this Colony supports colonyApi ${SDK_API_VERSION}.`,
    );
  }
  const manifest = validateManifest(json);

  if (manifest.icon && !files.has(manifest.icon)) {
    throw new PackageError(
      'missing_file',
      `manifest.json names icon "${manifest.icon}", which isn't in the package.`,
    );
  }
  if ((manifest.widgets?.length || manifest.pages?.length) && !files.has('frontend.js')) {
    throw new PackageError('missing_file', 'Modules with widgets or pages need frontend.js.');
  }

  const migrations = [...files.keys()].filter((f) => MIGRATION_NAME.test(f)).sort();
  migrations.forEach((f, i) => {
    const n = Number(MIGRATION_NAME.exec(f)?.[1]);
    if (n !== i + 1) {
      throw new PackageError(
        'invalid_manifest',
        `Migrations must be numbered 001, 002, ... without gaps (found ${f}).`,
      );
    }
  });

  return {
    manifest,
    files,
    sha256,
    migrations: migrations.map((f) => f.slice('migrations/'.length)),
  };
}

/**
 * Signature check hook. A no-op until package signing is switched on (minisign or cosign,
 * decided before the repo goes public; see ARCHITECTURE §6.1).
 */
export function verifySignature(_pkg: ModulePackage, _signature?: Uint8Array): void {}

/** Files under `root`, relative, sorted, `/`-separated. */
export async function listFiles(root: string, sub = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

/** Zip entries get a fixed timestamp so the same files always give the same sha256. */
const FIXED_MTIME = new Date('2000-01-01T00:00:00Z');

/** Zip a package folder (built module): sorted entries, fixed timestamps. */
export async function zipDir(dir: string): Promise<Uint8Array> {
  const files: Zippable = {};
  for (const rel of await listFiles(dir)) {
    files[rel] = [new Uint8Array(await readFile(join(dir, rel))), { mtime: FIXED_MTIME }];
  }
  return zipSync(files, { level: 9 });
}
