import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { FaviconError, findFavicon } from '../../hub/favicon.js';
import { AppearanceError, AppearanceInput, ThemeInput, ThemePatch } from '../../hub/appearance.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const STATUS = { not_found: 404, invalid: 400, in_use: 409, built_in: 409 } as const;

function mapError(err: unknown): never {
  if (err instanceof AppearanceError) {
    throw new HttpError(STATUS[err.code], `theme_${err.code}`, err.message, {
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
  }
  throw err;
}

export const UPLOAD_LIMITS = { bytes: 10 * 1024 * 1024 };

/** Images only, recognised by their first bytes (never by the client's content type). */
const SNIFF: { ext: string; type: string; test: (b: Buffer) => boolean }[] = [
  {
    ext: 'png',
    type: 'image/png',
    test: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  { ext: 'jpg', type: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    ext: 'webp',
    type: 'image/webp',
    test: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  },
  { ext: 'gif', type: 'image/gif', test: (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) },
];
const TYPE_OF: Record<string, string> = Object.fromEntries(
  SNIFF.map((s) => [s.ext, s.type]).concat([['jpeg', 'image/jpeg']]),
);

/**
 * Global appearance and themes. Reading is public: the sign-in page and public kiosk boards
 * are themed too, and nothing in it is secret. Changing it is for admins.
 */
export const appearanceRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const svc = hub.appearance;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });

  app.get('/appearance', { config: { access: 'public' } }, () => svc.get());
  app.put('/appearance', { ...admin, schema: { body: AppearanceInput } }, (req) =>
    svc.update(req.body, actor(req)).catch(mapError),
  );
  app.post('/themes', { ...admin, schema: { body: ThemeInput } }, (req) =>
    svc.createTheme(req.body, actor(req)).catch(mapError),
  );
  const Id = z.object({ id: z.string().max(40) });
  app.patch('/themes/:id', { ...admin, schema: { params: Id, body: ThemePatch } }, (req) =>
    svc.updateTheme(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.delete('/themes/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await svc.deleteTheme(req.params.id, actor(req)).catch(mapError);
    return reply.code(204).send();
  });
};

/**
 * Uploaded images (board backgrounds now, icons in 3.6): `POST /api/v1/uploads` with the raw
 * image as the body (admin), served from `/uploads/<sha256>.<ext>`. Names are content hashes,
 * so files are immutable and uploading the same image twice stores it once. Served publicly
 * (public kiosk boards show them); the hash is not guessable.
 */
export const uploadRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { config, hub }) => {
  const dir = join(config.dataDir, 'uploads');
  /** Content-addressed: the same image is stored once, and a name never changes meaning. */
  const store = async (body: Buffer, ext: string) => {
    const name = `${createHash('sha256').update(body).digest('hex')}.${ext}`;
    await mkdir(dir, { recursive: true, mode: 0o750 });
    // A name of its own: the same image uploaded twice at once would share the file.
    const tmp = join(dir, `.${name}.${process.pid}.${randomUUID()}.tmp`);
    await writeFile(tmp, body, { mode: 0o640 });
    await rename(tmp, join(dir, name));
    return `/uploads/${name}`;
  };

  await app.register(async (api) => {
    api.addContentTypeParser(
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/octet-stream'],
      { parseAs: 'buffer', bodyLimit: UPLOAD_LIMITS.bytes },
      (_req, body, done) => done(null, body),
    );
    api.post('/api/v1/uploads', { config: { access: 'admin' } }, async (req) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new HttpError(400, 'upload_invalid', 'Send the image as the request body.');
      }
      const kind = SNIFF.find((s) => s.test(body));
      if (!kind) {
        throw new HttpError(400, 'upload_invalid', 'Upload a PNG, JPEG, WebP or GIF image.');
      }
      return { url: await store(body, kind.ext), type: kind.type, bytes: body.length };
    });

    // "Use the site's icon" (app tiles): Colony fetches the site's icon once and keeps it as an
    // upload. Admins only, like uploads; never with an API key (it makes Colony fetch a URL).
    // When the site gives none (or hides behind a sign-in page), the icon library's icon
    // named exactly like the app (its name, else the address's first label) stands in.
    api.post('/api/v1/icons/from-site', { config: { access: 'admin' } }, async (req) => {
      const body = z
        .object({ url: z.string().min(1).max(2048), name: z.string().max(100).optional() })
        .safeParse(req.body);
      if (!body.success) throw new HttpError(400, 'icon_invalid', 'Send { url, name? }.');
      try {
        const img = await findFavicon(body.data.url);
        return { url: await store(img.bytes, img.ext) };
      } catch (err) {
        if (!(err instanceof FaviconError)) throw err;
        if (err.code !== 'invalid') {
          const ref = await libraryIcon([body.data.name, firstLabel(body.data.url)]);
          if (ref) return { url: ref };
        }
        throw new HttpError(err.code === 'invalid' ? 400 : 422, `icon_${err.code}`, err.message);
      }
    });

    const libraryIcon = async (names: (string | undefined)[]) => {
      for (const n of names) {
        const q = n?.trim().toLowerCase().replace(/\s+/g, '-');
        if (!q) continue;
        const hits = await hub.icons.search(q).catch(() => []);
        const exact = hits.find((h) => h.name === q);
        if (exact) return exact.ref;
      }
      return null;
    };
  });

  app.get<{ Params: { name: string } }>(
    '/uploads/:name',
    { config: { access: 'public' } },
    async (req, reply) => {
      const m = /^([0-9a-f]{64})\.(png|jpe?g|webp|gif)$/.exec(req.params.name);
      const body = m ? await readFile(join(dir, req.params.name)).catch(() => null) : null;
      if (!m || !body) return reply.code(404).send({ error: 'not_found', message: 'Not found.' });
      return reply
        .header('content-type', TYPE_OF[m[2]!]!)
        .header('cache-control', 'public, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .send(body);
    },
  );
};

/** `radarr` for https://radarr.example.com/ (nothing for an IP address). */
function firstLabel(url: string): string | undefined {
  try {
    const host = new URL(url).hostname;
    return /^[\d.]+$|:/.test(host) ? undefined : host.split('.')[0];
  } catch {
    return undefined;
  }
}
