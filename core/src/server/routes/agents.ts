import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { AgentError, EnrollInput } from '../../agents/service.js';
import { SpeedtestInput } from '../../agents/speedtest.js';
import { findBuild } from '../../agents/builds.js';
import { checkAddress } from '../../agents/address.js';
import { installPs1, installSh } from '../../agents/install.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';

function mapError(err: unknown): never {
  if (err instanceof AgentError) {
    const status =
      err.code === 'not_found'
        ? 404
        : err.code === 'invalid_token'
          ? 401
          : err.code === 'invalid'
            ? 400
            : 409;
    throw new HttpError(status, `agent_${err.code}`, err.message);
  }
  throw err;
}

const Id = z.object({ id: z.string().regex(/^ag_[0-9a-f]{16}$/) });

const actor = (req: { auth?: { user: { id: string } } | null; ip: string }) => ({
  actorType: 'user' as const,
  actorId: req.auth!.user.id,
  ip: req.ip,
});

/**
 * The agents' own endpoints, outside /api (ARCHITECTURE §8): enrollment, the WebSocket, and
 * downloads/install scripts. Agents aren't browsers: they send no Origin and no cookies, so
 * these routes use the `agent` access level (no same-origin check) and authenticate with
 * the one-time token or the agent's credential instead.
 */
export const agentEndpointRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { hub, limiters } = deps;

  app.post(
    '/agent/enroll',
    { config: { access: 'agent' }, schema: { body: EnrollInput } },
    async (req) => {
      const wait = limiters.agentEnroll.retryAfter(req.ip);
      if (wait) throw tooManyAttempts(wait);
      try {
        return await hub.agents.enroll(req.body, req.ip);
      } catch (err) {
        if (err instanceof AgentError && err.code === 'invalid_token')
          limiters.agentEnroll.fail(req.ip);
        return mapError(err);
      }
    },
  );

  app.get(
    '/agent/connect',
    {
      websocket: true,
      config: { access: 'agent' },
      // Refuse before the upgrade, so a revoked agent gets a plain 401 it can recognize.
      preValidation: async (req) => {
        const wait = limiters.agentAuth.retryAfter(req.ip);
        if (wait) throw tooManyAttempts(wait);
        const agent = await hub.agents.authenticate(req.headers.authorization);
        if (!agent) {
          limiters.agentAuth.fail(req.ip);
          throw new HttpError(401, 'agent_unauthorized', 'Unknown or revoked agent credential.');
        }
        (req as { agentRow?: unknown }).agentRow = agent;
      },
    },
    (socket, req) => {
      const agent = (req as { agentRow?: Parameters<typeof hub.agents.attach>[0] }).agentRow!;
      hub.agents.attach(agent, socket, req.ip);
    },
  );

  app.get(
    '/agent/download/:os/:arch',
    {
      config: { access: 'agent' },
      schema: { params: z.object({ os: z.string().max(16), arch: z.string().max(16) }) },
    },
    async (req, reply) => {
      const builds = hub.agentBuilds;
      const b = findBuild(builds, req.params.os, req.params.arch);
      if (!builds || !b) {
        throw new HttpError(
          404,
          'agent_build_missing',
          'This Colony has no agent build for that platform.',
        );
      }
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-length', b.size)
        .header('x-colony-agent-version', builds.version)
        .header('x-colony-agent-sha256', b.sha256)
        .header(
          'content-disposition',
          `attachment; filename="colony-agent${b.os === 'windows' ? '.exe' : ''}"`,
        )
        .send(createReadStream(path.join(builds.dir, b.file)));
    },
  );

  app.get('/agent/install.sh', { config: { access: 'agent' } }, async (_req, reply) =>
    reply
      .header('content-type', 'text/x-shellscript; charset=utf-8')
      .send(installSh(hub.agentBuilds, deps.agentCert ?? null)),
  );
  app.get('/agent/install.ps1', { config: { access: 'agent' } }, async (_req, reply) =>
    reply.header('content-type', 'text/plain; charset=utf-8').send(installPs1(hub.agentBuilds)),
  );
};

/** Admin API for agents under /api/v1. */
/**
 * The Docker agent image to suggest, always pinned. A local build (`install.sh --build`) or a
 * development core has no published images: it points at the `:local` tag that
 * `install.sh --build` builds. A release points at the agent of the same version.
 */
export function agentImage(localBuild: boolean, version: string | null): string {
  const repo = 'ghcr.io/soup9x/colony-agent';
  if (localBuild || !version || version.startsWith('0.0.0-')) return `${repo}:local`;
  return `${repo}:${version}`;
}

export const agentApiRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { hub, settings } = deps;

  app.get('/agents', { config: { access: 'user' } }, async () => ({
    items: await hub.agents.list(),
  }));

  app.get('/agents/:id', { config: { access: 'user' }, schema: { params: Id } }, (req) =>
    hub.agents.get(req.params.id).catch(mapError),
  );

  /** What the install-command generator needs. */
  app.get('/agents/connection', { config: { access: 'admin' } }, async () => {
    const cert = deps.agentCert ?? null;
    const builds = hub.agentBuilds;
    return {
      fingerprint: cert?.fingerprint ?? null,
      spkiPin: cert?.spkiPin ?? null,
      builds: builds
        ? {
            version: builds.version,
            platforms: builds.files.map((f) => ({ os: f.os, arch: f.arch })),
          }
        : null,
      dockerImage: agentImage(deps.config.localBuild, builds?.version ?? null),
      localBuild: deps.config.localBuild,
      // This host's LAN address (install.sh writes it), offered next to the page's address.
      lanUrl: deps.config.lanUrl,
      // What the Docker agent must be given access to (the docker collector needs the socket).
      collectors: hub.agents.requiredCollectors(),
      autoUpdate: (await settings.get()).agentAutoUpdate,
    };
  });

  // Does an address for install commands work? (DNS + Colony's /agent/install.sh, from the server.)
  app.post(
    '/agents/check-address',
    {
      config: { access: 'admin' },
      schema: { body: z.object({ url: z.string().min(1).max(300) }) },
    },
    (req) => checkAddress(req.body.url),
  );

  app.post(
    '/agents/tokens',
    {
      config: { access: 'admin' },
      schema: { body: z.object({ deviceId: z.number().int().positive().nullish() }) },
    },
    (req) =>
      hub.agents
        .createToken({ deviceId: req.body.deviceId ?? null, userId: req.auth!.user.id })
        .catch(mapError),
  );

  app.patch(
    '/agents/:id',
    {
      config: { access: 'admin' },
      schema: { params: Id, body: z.object({ name: z.string().trim().min(1).max(100) }) },
    },
    (req) => hub.agents.rename(req.params.id, req.body.name, actor(req)).catch(mapError),
  );

  // Turn the speed test on or off and schedule it, on a host that allows it.
  app.put(
    '/agents/:id/speedtest',
    { config: { access: 'admin' }, schema: { params: Id, body: SpeedtestInput } },
    (req) => hub.agents.setSpeedtest(req.params.id, req.body, actor(req)).catch(mapError),
  );

  app.post(
    '/agents/:id/revoke',
    { config: { access: 'admin' }, schema: { params: Id } },
    async (req) => {
      await hub.agents.revoke(req.params.id, actor(req)).catch(mapError);
      return hub.agents.get(req.params.id);
    },
  );

  app.post(
    '/agents/:id/update',
    { config: { access: 'admin' }, schema: { params: Id } },
    async (req) => {
      await hub.agents.requestUpdate(req.params.id, actor(req)).catch(mapError);
      return { ok: true };
    },
  );

  app.delete(
    '/agents/:id',
    { config: { access: 'admin' }, schema: { params: Id } },
    async (req) => {
      await hub.agents.delete(req.params.id, actor(req)).catch(mapError);
      return { ok: true };
    },
  );

  app.put(
    '/agents/settings',
    { config: { access: 'admin' }, schema: { body: z.object({ autoUpdate: z.boolean() }) } },
    async (req) => {
      await settings.update({ agentAutoUpdate: req.body.autoUpdate });
      return { autoUpdate: req.body.autoUpdate };
    },
  );
};
