import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Icon library (SPEC: Icons). Search across open icon sets served by a CDN (jsDelivr by
 * default, `COLONY_ICON_CDN` to use a mirror), with the index and every icon used cached
 * under `<data>/icons`, so the picker and boards work offline after the first fetch.
 *
 * An icon reference is one of:
 *   `<set>:<file>`        e.g. `di:plex.svg` (served from /icons/<set>/<file>)
 *   `/uploads/<sha>.<ext>` an uploaded image
 *   `http(s)://…`         any image URL
 */

export interface IconHit {
  ref: string;
  set: string;
  name: string;
  url: string;
}

interface Entry {
  /** File name in the set, with extension. */
  file: string;
  /** What people search for. */
  name: string;
  /** Simple Icons: brand color, baked into the SVG (they're black otherwise). */
  color?: string;
}

interface IconSet {
  id: string;
  name: string;
  license: string;
  homepage: string;
  indexPath: string;
  parse: (json: unknown) => Entry[];
  filePath: (e: Entry) => string;
}

const DI = '/gh/homarr-labs/dashboard-icons@main';
const SH = '/gh/selfhst/icons@main';
const SI = '/npm/simple-icons@latest';

/** One entry per name, the best format available: SVG, then WebP, then PNG. */
function byFormat(lists: Record<string, string[]>): Entry[] {
  const out = new Map<string, Entry>();
  for (const ext of ['png', 'webp', 'svg']) {
    for (const f of lists[ext] ?? []) {
      const name = f.replace(/\.[a-z]+$/, '');
      out.set(name, { file: `${name}.${ext}`, name });
    }
  }
  return [...out.values()];
}

export const ICON_SETS: IconSet[] = [
  {
    id: 'di',
    name: 'Dashboard Icons',
    license: 'Apache-2.0',
    homepage: 'https://github.com/homarr-labs/dashboard-icons',
    indexPath: `${DI}/tree.json`,
    parse: (j) => byFormat(j as Record<string, string[]>),
    filePath: (e) => `${DI}/${e.file.split('.').pop()}/${e.file}`,
  },
  {
    id: 'sh',
    name: 'selfh.st icons',
    license: 'CC-BY-4.0',
    homepage: 'https://github.com/selfhst/icons',
    indexPath: `${SH}/index.json`,
    parse: (j) =>
      (j as { Name?: string; Reference?: string; SVG?: string; WebP?: string; PNG?: string }[])
        .filter((x) => x.Reference)
        .map((x) => {
          const ext = x.SVG === 'Yes' ? 'svg' : x.WebP === 'Yes' ? 'webp' : 'png';
          return { file: `${x.Reference}.${ext}`, name: `${x.Reference} ${x.Name ?? ''}`.trim() };
        }),
    filePath: (e) => `${SH}/${e.file.split('.').pop()}/${e.file}`,
  },
  {
    id: 'si',
    name: 'Simple Icons',
    license: 'CC0-1.0',
    homepage: 'https://simpleicons.org',
    indexPath: `${SI}/data/simple-icons.json`,
    parse: (j) => {
      const list = Array.isArray(j) ? j : ((j as { icons?: unknown[] }).icons ?? []);
      return (list as { title: string; slug?: string; hex?: string }[])
        .filter((x) => x.slug)
        .map((x) => ({
          file: `${x.slug}.svg`,
          name: `${x.slug} ${x.title}`,
          ...(x.hex && /^[0-9a-f]{6}$/i.test(x.hex) ? { color: `#${x.hex}` } : {}),
        }));
    },
    filePath: (e) => `${SI}/icons/${e.file}`,
  },
];

export const ICON_LIMITS = {
  indexBytes: 8 * 1024 * 1024,
  fileBytes: 1024 * 1024,
  /** Refresh a cached index after this long (in the background; the old one is used). */
  indexMaxAgeMs: 7 * 24 * 3600_000,
  timeoutMs: 15_000,
  results: 60,
};

export const ICON_FILE = /^[a-z0-9][a-z0-9._-]{0,120}\.(svg|png|webp)$/;
export const ICON_REF =
  /^(?:(?:di|sh|si):[a-z0-9][a-z0-9._-]{0,120}\.(?:svg|png|webp)|\/uploads\/[0-9a-f]{64}\.(?:png|jpe?g|webp|gif)|https?:\/\/\S{1,450})$/;

export class IconError extends Error {
  constructor(
    readonly code: 'not_found' | 'offline',
    message: string,
  ) {
    super(message);
  }
}

const TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  webp: 'image/webp',
};

export class IconService {
  private readonly indexes = new Map<string, { entries: Map<string, Entry>; at: number }>();
  private readonly loading = new Map<string, Promise<Map<string, Entry>>>();

  constructor(
    private readonly opts: {
      dataDir: string;
      cdn: string;
      fetch?: typeof fetch;
      now?: () => number;
      log?: { warn: (o: object, m: string) => void };
    },
  ) {}

  private get fetcher() {
    return this.opts.fetch ?? fetch;
  }
  private now() {
    return (this.opts.now ?? Date.now)();
  }
  private dir(set: string) {
    return join(this.opts.dataDir, 'icons', set);
  }

  sets() {
    return ICON_SETS.map((s) => ({
      id: s.id,
      name: s.name,
      license: s.license,
      homepage: s.homepage,
      cached: this.indexes.get(s.id)?.entries.size ?? null,
    }));
  }

  /** Best matches first: exact name, then prefix, then substring. */
  async search(query: string, setIds?: string[]): Promise<IconHit[]> {
    const q = query.trim().toLowerCase().replace(/\s+/g, '-');
    if (!q) return [];
    const sets = ICON_SETS.filter((s) => !setIds?.length || setIds.includes(s.id));
    const scored: { hit: IconHit; score: number }[] = [];
    const errors: unknown[] = [];
    await Promise.all(
      sets.map(async (s) => {
        let idx: Map<string, Entry>;
        try {
          idx = await this.index(s.id);
        } catch (e) {
          errors.push(e);
          return;
        }
        for (const e of idx.values()) {
          const base = e.file.replace(/\.[a-z]+$/, '');
          const hay = e.name.toLowerCase();
          const score =
            base === q ? 0 : base.startsWith(q) ? 1 : hay.includes(q) ? 2 + base.length / 1000 : -1;
          if (score < 0) continue;
          scored.push({
            score: score + base.length / 10_000,
            hit: {
              ref: `${s.id}:${e.file}`,
              set: s.id,
              name: base,
              url: `/icons/${s.id}/${e.file}`,
            },
          });
        }
      }),
    );
    if (!scored.length && errors.length === sets.length && sets.length) {
      throw new IconError('offline', "The icon library can't be reached, and it isn't cached yet.");
    }
    return scored
      .sort((a, b) => a.score - b.score || a.hit.ref.localeCompare(b.hit.ref))
      .slice(0, ICON_LIMITS.results)
      .map((s) => s.hit);
  }

  /**
   * An icon's bytes: from the cache, else fetched once and cached for good. With `cachedOnly`
   * nothing is fetched or written: an icon not on disk yet is not found (signed-out visitors).
   */
  async file(
    setId: string,
    file: string,
    opts: { cachedOnly?: boolean } = {},
  ): Promise<{ body: Buffer; type: string }> {
    const set = ICON_SETS.find((s) => s.id === setId);
    if (!set || !ICON_FILE.test(file)) throw new IconError('not_found', 'No such icon.');
    const type = TYPES[file.split('.').pop()!]!;
    const path = join(this.dir(setId), 'files', file);
    const cached = await readFile(path).catch(() => null);
    if (cached) return { body: cached, type };
    if (opts.cachedOnly) throw new IconError('not_found', 'No such icon.');

    const entry = (await this.index(setId)).get(file);
    if (!entry) throw new IconError('not_found', 'No such icon.');
    let body = await this.download(set.filePath(entry), ICON_LIMITS.fileBytes);
    if (entry.color && type === 'image/svg+xml') {
      // Simple Icons are single-path black SVGs: give them their brand color.
      body = Buffer.from(body.toString('utf8').replace(/<svg\b/, `<svg fill="${entry.color}"`));
    }
    await this.write(path, body);
    return { body, type };
  }

  /** The set's index: memory, then disk (refreshed in the background when old), then CDN. */
  private async index(setId: string): Promise<Map<string, Entry>> {
    const mem = this.indexes.get(setId);
    if (mem) {
      if (this.now() - mem.at > ICON_LIMITS.indexMaxAgeMs) void this.refresh(setId).catch(() => {});
      return mem.entries;
    }
    const path = join(this.dir(setId), 'index.json');
    const disk = await readFile(path, 'utf8').catch(() => null);
    if (disk) {
      try {
        const entries = new Map((JSON.parse(disk) as Entry[]).map((e) => [e.file, e]));
        const at = (await stat(path)).mtimeMs;
        this.indexes.set(setId, { entries, at });
        if (this.now() - at > ICON_LIMITS.indexMaxAgeMs) void this.refresh(setId).catch(() => {});
        return entries;
      } catch {
        // corrupt cache: fetch again
      }
    }
    return this.refresh(setId);
  }

  private refresh(setId: string): Promise<Map<string, Entry>> {
    let p = this.loading.get(setId);
    if (p) return p;
    p = (async () => {
      const set = ICON_SETS.find((s) => s.id === setId)!;
      try {
        const raw = await this.download(set.indexPath, ICON_LIMITS.indexBytes);
        const list = set
          .parse(JSON.parse(raw.toString('utf8')))
          .filter((e) => ICON_FILE.test(e.file));
        await this.write(join(this.dir(setId), 'index.json'), Buffer.from(JSON.stringify(list)));
        const entries = new Map(list.map((e) => [e.file, e]));
        this.indexes.set(setId, { entries, at: this.now() });
        return entries;
      } catch (err) {
        this.opts.log?.warn({ err, set: setId }, 'icon index fetch failed');
        const stale = this.indexes.get(setId);
        if (stale) {
          stale.at = this.now(); // don't retry on every search while offline
          return stale.entries;
        }
        throw new IconError(
          'offline',
          "The icon library can't be reached, and it isn't cached yet.",
        );
      } finally {
        this.loading.delete(setId);
      }
    })();
    this.loading.set(setId, p);
    return p;
  }

  private async download(path: string, max: number): Promise<Buffer> {
    const res = await this.fetcher(`${this.opts.cdn.replace(/\/$/, '')}${path}`, {
      signal: AbortSignal.timeout(ICON_LIMITS.timeoutMs),
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > max) throw new Error(`${path} is too large`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > max) throw new Error(`${path} is too large`);
    return body;
  }

  private async write(path: string, body: Buffer) {
    await mkdir(join(path, '..'), { recursive: true, mode: 0o750 });
    // A name of its own: two requests for the same new icon would otherwise share the file.
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, body, { mode: 0o640 });
    await rename(tmp, path);
  }
}
