import { execFile } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** libpq environment for pg_dump/pg_restore, so the password never appears in argv. */
export function pgEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const u = new URL(databaseUrl);
  return {
    ...process.env,
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
  };
}

/**
 * Dump the whole database (custom format) into <dataDir>/backups/<prefix>-<label>.dump.
 * Used right before migrations; keeps only the newest `keep` dumps with the same prefix.
 */
export async function dumpDatabase(
  databaseUrl: string,
  dataDir: string,
  opts: { prefix: string; label: string; keep?: number },
): Promise<string> {
  const dir = join(dataDir, 'backups');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${opts.prefix}-${opts.label}.dump`);
  await run('pg_dump', ['--format=custom', '--no-owner', `--file=${file}`], {
    env: pgEnv(databaseUrl),
    maxBuffer: 16 * 1024 * 1024,
  });
  // Labels start with an ISO timestamp, so name order is chronological.
  const old = (await readdir(dir))
    .filter((f) => f.startsWith(`${opts.prefix}-`) && f.endsWith('.dump'))
    .sort();
  const keep = opts.keep ?? 5;
  for (const f of old.slice(0, Math.max(0, old.length - keep))) await rm(join(dir, f));
  return file;
}
