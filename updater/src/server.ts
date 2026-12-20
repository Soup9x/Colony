import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { RequestError, type Updater } from './updater.js';

/**
 * The updater's API, on the Compose network only (no published port). Every call but
 * /healthz needs the token Colony shares with it through .env (COLONY_UPDATER_TOKEN).
 *
 *   GET  /healthz     → ok (for the container health check)
 *   GET  /v1/status   → { version, busy, job }
 *   POST /v1/check    { kind?, target, from } → 200 { ok } when /v1/update would take it
 *                     (bar the backup); else the same refusal. Changes nothing.
 *   POST /v1/update   { kind?, target, from, backup, token? } → 202 { job }
 */
export function createApi(opts: { updater: Updater; token: string; version: string }): Server {
  const want = digest(opts.token);
  const authorized = (req: IncomingMessage) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    return m ? timingSafeEqual(digest(m[1]!), want) : false;
  };

  return createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (err instanceof RequestError) {
        send(res, err.status, { error: err.code, message: err.message });
      } else {
        send(res, 500, {
          error: 'internal',
          message: err instanceof Error ? err.message : 'error',
        });
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true });
    if (!authorized(req))
      return send(res, 401, { error: 'unauthorized', message: 'Bad or missing token.' });
    if (req.method === 'GET' && path === '/v1/status') {
      const u = opts.updater;
      return send(res, 200, { version: opts.version, busy: u.busy, job: u.job });
    }
    if (req.method === 'POST' && path === '/v1/check') {
      await opts.updater.check((await readJson(req)) as never);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && path === '/v1/update') {
      const body = await readJson(req);
      const job = await opts.updater.start(body as never);
      return send(res, 202, { job });
    }
    return send(res, 404, { error: 'not_found', message: 'No such endpoint.' });
  }
}

const digest = (s: string) => createHash('sha256').update(s).digest();

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 4096) throw new RequestError('too_large', 'Request body too large.', 413);
    chunks.push(c as Buffer);
  }
  try {
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new RequestError('bad_request', 'Expected a JSON object.');
}
