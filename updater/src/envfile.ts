import { chmod, chown, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * The install's `.env`, edited the way a person would: one `KEY=value` line changes,
 * everything else (comments, order, other secrets) stays byte for byte. The file keeps its
 * owner and mode (it's 600: it holds the master key).
 */
export async function readEnvValue(file: string, key: string): Promise<string | null> {
  const text = await readFile(file, 'utf8');
  return getValue(text, key);
}

export function getValue(text: string, key: string): string | null {
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m?.[1] === key) return unquote(m[2]!.trim());
  }
  return null;
}

const unquote = (v: string) =>
  (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))
    ? v.slice(1, -1)
    : v;

/** Returns the new text: the key's line replaced, or appended when missing. */
export function setValue(text: string, key: string, value: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new Error(`refusing to write ${key}=${value}`);
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else {
    if (lines.at(-1) === '') lines.pop();
    lines.push(`${key}=${value}`, '');
  }
  return lines.join('\n');
}

export async function writeEnvValue(file: string, key: string, value: string): Promise<void> {
  const [text, st] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
  const next = setValue(text, key, value);
  if (next === text) return;
  // Same folder, then rename: the file is never half-written.
  const tmp = join(dirname(file), `.env.colony-updater.tmp`);
  await writeFile(tmp, next, { mode: st.mode & 0o777 });
  await chmod(tmp, st.mode & 0o777);
  await chown(tmp, st.uid, st.gid).catch(() => {}); // not root (tests): keep ours
  await rename(tmp, file);
}
