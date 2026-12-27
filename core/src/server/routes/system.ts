import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { PASSWORD_MAX, verifyPassword } from '../../auth/passwords.js';
import { BackupError } from '../../backup/service.js';
import { users } from '../../db/schema/index.js';
import { CORE_METRICS, HeartbeatError } from '../../hub/selfmon.js';
import { CORE_VERSION } from '../../version.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';

const STATUS = { not_found: 404, invalid: 400, busy: 409 } as const;

function mapError(err: unknown): never {
  if (err instanceof BackupError)
    throw new HttpError(STATUS[err.code], `backup_${err.code}`, err.message);
  if (err instanceof HeartbeatError) throw new HttpError(400, 'heartbeat_invalid', err.message);
  throw err;
}

const BackupId = z.object({ id: z.string().max(80) });

/**
 * Admin → Backups and Admin → System: backup list, schedule, back up now, delete, restore
 * (password required; Colony restarts to do it), the self-heartbeat and Colony's own health.
 */
export const systemRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { hub } = deps;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });

  const backupSettings = async () => {
    const s = await deps.settings.get();
    return {
      backupSchedule: s.backupSchedule,
      backupHour: s.backupHour,
      backupKeep: s.backupKeep,
      backupCopyDir: s.backupCopyDir,
      timezone: s.timezone,
    };
  };

  app.get('/backups', admin, async () => {
    // Read first: the page stops asking once it changes, so the rest must be at least as new.
    const last = await hub.backups.last();
    return {
      ...(await hub.backups.list()),
      status: await hub.status.get('backup').then((x) => ({ state: x.state, reason: x.reason })),
      last,
      settings: await backupSettings(),
    };
  });

  app.patch(
    '/backups/settings',
    {
      ...admin,
      schema: {
        body: z
          .object({
            backupSchedule: z.enum(['off', 'daily', 'weekly']),
            backupHour: z.number().int().min(0).max(23),
            backupKeep: z.number().int().min(1).max(90),
            backupCopyDir: z.string().max(200).nullable(),
          })
          .partial()
          .strict(),
      },
    },
    async (req) => {
      await hub.backups.updateSettings(req.body).catch(mapError);
      await recordActivity(deps.db, {
        ...actor(req),
        action: 'settings.update',
        result: 'ok',
        details: { changed: Object.keys(req.body) },
        ip: req.ip,
      });
      return backupSettings();
    },
  );

  /** Back up now: queued as a job (Admin → Jobs shows it). */
  app.post('/backups', admin, async (req, reply) => {
    const jobId = await hub.backups.enqueue('manual', { type: 'user', id: req.auth!.user.id });
    return reply.code(202).send({ jobId });
  });

  app.delete('/backups/:id', { ...admin, schema: { params: BackupId } }, async (req, reply) => {
    await hub.backups.delete(req.params.id, actor(req)).catch(mapError);
    return reply.code(204).send();
  });

  /**
   * Restore a backup: needs the admin's password. A backup of the current state is made
   * first; then Colony stops, and Docker's restart policy starts it again, which restores.
   */
  app.post(
    '/backups/:id/restore',
    {
      ...admin,
      schema: {
        params: BackupId,
        body: z.object({ password: z.string().min(1).max(PASSWORD_MAX) }),
      },
    },
    async (req, reply) => {
      const user = req.auth!.user;
      const key = `restore:${user.id}`;
      const wait = deps.limiters.login.retryAfter(key);
      if (wait > 0) throw tooManyAttempts(wait);
      const [row] = await deps.db.select().from(users).where(eq(users.id, user.id));
      if (!row || !(await verifyPassword(row.passwordHash, req.body.password))) {
        deps.limiters.login.fail(key);
        throw new HttpError(401, 'invalid_credentials', 'The password is wrong.');
      }
      deps.limiters.login.reset(key);
      const r = await hub.backups.requestRestore(req.params.id, actor(req)).catch(mapError);
      await reply.code(202).send({ ...r, restarting: true });
      // After the answer is out: a normal shutdown, then Docker starts Colony again.
      setTimeout(() => hub.backups.restart(), 500).unref();
      return reply;
    },
  );

  app.get('/system', admin, async () => {
    const mods = hub.modules.list();
    const backupStatus = await hub.status.get('backup');
    return {
      version: CORE_VERSION,
      build: deps.config.build,
      startedAt: hub.selfmon.startedAt.toISOString(),
      safeMode: deps.config.safeMode,
      metrics: hub.selfmon.latest,
      metricKeys: CORE_METRICS,
      modules: {
        total: mods.length,
        running: mods.filter((m) => m.run.state === 'running').length,
        failed: mods.filter((m) => m.run.state === 'failed').length,
      },
      ...(await hub.selfmon.problems()),
      backup: {
        state: backupStatus.state,
        reason: backupStatus.reason,
        last: await hub.backups.last(),
      },
      heartbeat: await hub.selfmon.heartbeat(),
    };
  });

  app.patch(
    '/system/heartbeat',
    {
      ...admin,
      schema: {
        body: z
          .object({
            /** string = set, null = remove, absent = keep. */
            url: z.string().max(500).nullable().optional(),
            intervalSec: z.number().int().min(30).max(3600).optional(),
          })
          .strict(),
      },
    },
    async (req) => {
      if (req.body.url !== undefined) await hub.selfmon.setUrl(req.body.url).catch(mapError);
      if (req.body.intervalSec !== undefined)
        await deps.settings.update({ heartbeatIntervalSec: req.body.intervalSec });
      await recordActivity(deps.db, {
        ...actor(req),
        action: 'heartbeat.update',
        result: 'ok',
        details: {
          ...(req.body.url !== undefined ? { url: req.body.url === null ? 'removed' : 'set' } : {}),
          ...(req.body.intervalSec !== undefined ? { intervalSec: req.body.intervalSec } : {}),
        },
        ip: req.ip,
      });
      if (req.body.url) await hub.selfmon.ping().catch(() => {});
      return hub.selfmon.heartbeat();
    },
  );
};
