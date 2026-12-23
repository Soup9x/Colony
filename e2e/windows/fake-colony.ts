/**
 * A stand-in Colony for testing the Windows agent install on a real Windows PowerShell 5.1
 * (CI job `windows-agent`), where the real core can't run (it needs TimescaleDB).
 *
 * What it shares with the real core is what's under test: the self-signed certificate,
 * plain HTTP and agent TLS on one port (TLS sniffing), the served install.ps1 and the
 * one-liner the UI generates. Enrollment and the agent socket are minimal fakes.
 *
 *   tsx e2e/windows/fake-colony.ts <colony-agent.exe> [port]
 *
 * Port + 1 is the same Colony behind a "reverse proxy" (as through a Cloudflare tunnel): HTTPS
 * for `localhost` with a certificate that isn't Colony's, which the test makes Windows trust.
 * Requests without a User-Agent get Cloudflare's 1010 block, as its Browser Integrity Check may do.
 *
 * Test-only endpoints under /_test: POST token, GET command?token=...[&os=linux][&address=...],
 * GET state, GET proxy-cert.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createSelfSigned, describe } from '../../core/src/agents/cert.js';
import { installPs1, installSh } from '../../core/src/agents/install.js';
import { createSniffingServer } from '../../core/src/agents/sniff.js';
import { agentCommands } from '../../web/src/app/devices/commands.js';

const [exePath, portArg] = process.argv.slice(2);
if (!exePath) throw new Error('usage: fake-colony.ts <colony-agent.exe> [port]');
const exe = readFileSync(exePath);
const builds = {
  version: '1.0.0-test',
  dir: '',
  files: [
    {
      os: 'windows',
      arch: 'amd64',
      file: 'colony-agent.exe',
      sha256: createHash('sha256').update(exe).digest('hex'),
      size: statSync(exePath).size,
    },
  ],
};
// Optional: a Linux agent too (FAKE_LINUX_AGENT), to run the Linux one-liner the same way.
const linuxPath = process.env.FAKE_LINUX_AGENT;
const linux = linuxPath ? readFileSync(linuxPath) : null;
if (linux) {
  builds.files.push({
    os: 'linux',
    arch: 'amd64',
    file: 'colony-agent',
    sha256: createHash('sha256').update(linux).digest('hex'),
    size: linux.length,
  });
}
const pem = createSelfSigned();
const cert = describe(pem.key, pem.cert);
const proxyPem = createSelfSigned(new Date(), { dnsNames: ['localhost'] });

const tokens = new Map<string, boolean>(); // token -> used
const agents = new Map<string, string>(); // agentId -> credential
const state = { enrolled: [] as string[], connected: [] as string[], refused: 0 };
let port = Number(portArg ?? 0);

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
function text(res: ServerResponse, s: string) {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(s);
}
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const c of req) raw += String(c);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    if (url.pathname === '/readyz') return res.end('ready');
    if (url.pathname.startsWith('/agent/') && !req.headers['user-agent']) {
      return res.writeHead(403, { 'content-type': 'text/plain' }).end('error code: 1010');
    }
    if (url.pathname === '/_test/proxy-cert') return text(res, proxyPem.cert);
    if (url.pathname === '/agent/install.ps1') return text(res, installPs1(builds));
    if (url.pathname === '/agent/install.sh') return text(res, installSh(builds, cert));
    if (url.pathname === '/agent/download/linux/amd64' && linux) {
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(linux);
    }
    if (url.pathname === '/agent/download/windows/amd64') {
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(exe);
    }
    if (url.pathname === '/agent/enroll' && req.method === 'POST') {
      const b = await body(req);
      const token = String(b.token ?? '');
      if (tokens.get(token) !== false) {
        state.refused++;
        return json(res, 401, {
          error: 'agent_invalid_token',
          message: 'That enrollment code is invalid, used or expired.',
        });
      }
      tokens.set(token, true);
      const id = `ag_${randomBytes(8).toString('hex')}`;
      const credential = randomBytes(32).toString('base64url');
      agents.set(id, credential);
      state.enrolled.push(id);
      return json(res, 200, { agentId: id, credential });
    }
    if (url.pathname === '/_test/token' && req.method === 'POST') {
      const token = `cet_${randomBytes(24).toString('base64url')}`;
      tokens.set(token, false);
      return json(res, 200, { token });
    }
    if (url.pathname === '/_test/command') {
      // Exactly what the UI shows for "http://127.0.0.1:<port>" (Colony on its own port).
      const c = agentCommands(
        url.searchParams.get('address') ?? `http://127.0.0.1:${port}`,
        {
          fingerprint: cert.fingerprint,
          spkiPin: cert.spkiPin,
          dockerImage: 'ghcr.io/soup9x/colony-agent:local',
          collectors: [],
        },
        url.searchParams.get('token') ?? '',
        false,
      );
      if (!c) return json(res, 400, { error: 'invalid_address' });
      return text(res, url.searchParams.get('os') === 'linux' ? c.linux : c.windows);
    }
    if (url.pathname === '/_test/state')
      return json(res, 200, { ...state, fingerprint: cert.fingerprint });
    json(res, 404, { error: 'not_found' });
  } catch (err) {
    json(res, 500, { error: 'internal', message: String(err) });
  }
});

// The agent's WebSocket: check its credential, complete the handshake, send an empty config.
http.on('upgrade', (req, socket) => {
  const auth = /^Bearer (ag_[0-9a-f]+)\.(.+)$/.exec(req.headers.authorization ?? '');
  if (!auth || agents.get(auth[1]!) !== auth[2] || req.url !== '/agent/connect') {
    socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const accept = createHash('sha1')
    .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const msg = Buffer.from(
    JSON.stringify({ type: 'config', agentId: auth[1], compatible: true, collectors: {} }),
  );
  socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
  if (!state.connected.includes(auth[1]!)) state.connected.push(auth[1]!);
  socket.on('data', () => {}); // hello, pings: not needed here
  socket.on('error', () => {});
});

const front = createSniffingServer({ http, tls: cert });
const proxy = createSniffingServer({ http, tls: proxyPem });
front.listen(port, '127.0.0.1', () => {
  port = (front.address() as { port: number }).port;
  proxy.listen(port + 1, '127.0.0.1', () => console.log(`READY ${port} ${cert.fingerprint}`));
});
