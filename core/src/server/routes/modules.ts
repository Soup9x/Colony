import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { isDeepStrictEqual } from 'node:util';
import type { ManifestPermissions } from '@colony/sdk';
import type { FastifyRequest } from 'fastify';
import { and, desc, eq, gte, lt, type SQL } from 'drizzle-orm';
import semver from 'semver';
import { z } from 'zod';
import { moduleLogs } from '../../db/schema/index.js';
import { ModuleError, type ModuleView } from '../../modules/manager.js';
import { PACKAGE_LIMITS, PackageError, readPackage } from '../../modules/package.js';
import { addedPermissions, describePermissions } from '../../modules/permissions.js';
import {
  RegistryError,
  type RegistryModule,
  type RegistryVersion,
} from '../../modules/registry.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const MODULE_STATUS: Record<ModuleError['code'], number> = {
  not_installed: 404,
  already_installed: 409,
  requires_unmet: 409,
  not_approved: 409,
  downgrade: 409,
  upgrade_failed: 500,
  install_failed: 500,
  no_rollback: 409,
  invalid_settings: 400,
  busy: 409,
};

function mapError(err: unknown): never {
  if (err instanceof ModuleError)
    throw new HttpError(MODULE_STATUS[err.code], `module_${err.code}`, err.message);
  if (err instanceof PackageError) throw new HttpError(400, 'package_invalid', err.message);
  if (err instanceof RegistryError) {
    throw new HttpError(err.code === 'not_found' ? 404 : 502, `registry_${err.code}`, err.message);
  }
  throw err;
}

const Id = z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/) });

/** Admin → Modules and Admin → Jobs (ARCHITECTURE §6.5). Admins only. */
export const moduleRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub, db }) => {
  const actor = (req: FastifyRequest) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });
  const admin = { config: { access: 'admin' as const } };

  // Zip uploads arrive as the raw request body.
  app.addContentTypeParser(
    ['application/zip', 'application/octet-stream'],
    { parseAs: 'buffer', bodyLimit: PACKAGE_LIMITS.zipBytes },
    (_req, body, done) => done(null, body),
  );

  app.get('/modules', admin, async () => ({ items: hub.modules.list() }));

  app.get('/modules/:id', { ...admin, schema: { params: Id } }, async (req) => {
    try {
      return hub.modules.view(req.params.id);
    } catch (err) {
      mapError(err);
    }
  });

  /**
   * What the marketplace offers of a module here: its newest version that this Colony can
   * run, and what's in the way of a newer one.
   */
  const offer = (m: RegistryModule) => {
    const unmet = (v: RegistryVersion) => [
      ...(v.colonyApi === 1 ? [] : ['Needs a newer Colony. Update Colony first.']),
      ...hub.modules.unmetRequirements({ requires: v.requires }),
    ];
    // Newest first (RegistryService sorts them).
    const newest = m.versions[0]!;
    const fits = m.versions.find((v) => unmet(v).length === 0);
    return {
      version: fits ?? newest,
      fits: fits !== undefined,
      blocked: fits === newest ? null : { version: newest.version, reasons: unmet(newest) },
    };
  };

  /**
   * Install or upgrade from the registry. `approve` covers the permissions the registry
   * lists, which is what the admin was shown: if the package asks for anything else, it waits
   * for approval like any other.
   */
  const fromRegistry = async (id: string, wanted: string | undefined, approve: boolean) => {
    const module = (await hub.registry.list()).find((m) => m.id === id);
    if (!module) throw new RegistryError('not_found', `No module "${id}" in the registry.`);
    const version = wanted ?? offer(module).version.version;
    const pkg = await hub.registry.fetchPackage(id, version);
    const shown = module.versions.find((v) => v.version === version)?.permissions;
    const asShown = shown === undefined || isDeepStrictEqual(shown, pkg.manifest.permissions ?? {});
    return { pkg, approve: approve && asShown };
  };

  /** The registry, with what's installed and whether an update is available. */
  app.get(
    '/modules/catalog',
    { ...admin, schema: { querystring: z.object({ refresh: z.enum(['0', '1']).optional() }) } },
    async (req) => {
      const items = await hub.registry.list({ refresh: req.query.refresh === '1' }).catch(mapError);
      return {
        marketplace: hub.registry.marketplace(),
        items: items.map((m) => {
          const installed = hub.modules.get(m.id);
          const o = offer(m);
          const permissions = o.version.permissions as ManifestPermissions | undefined;
          return {
            ...m,
            latest: o.version.version,
            installable: o.fits,
            blocked: o.blocked,
            /** null: this entry doesn't say; the approval screen follows the download. */
            permissions: permissions ? describePermissions(permissions) : null,
            /** What an update asks for beyond what was approved. */
            newPermissions:
              installed && permissions
                ? addedPermissions(installed.approvedPermissions, permissions)
                : [],
            notes: hub.modules.warnings({ id: m.id, requires: o.version.requires }),
            installedVersion: installed?.version ?? null,
            updateAvailable:
              installed !== undefined && o.fits && semver.gt(o.version.version, installed.version),
          };
        }),
      };
    },
  );

  app.post(
    '/modules/install',
    {
      ...admin,
      schema: {
        body: z.object({
          id: Id.shape.id,
          version: z.string().max(50).optional(),
          approve: z.boolean().default(false),
        }),
      },
    },
    async (req) => {
      const { pkg, approve } = await fromRegistry(
        req.body.id,
        req.body.version,
        req.body.approve,
      ).catch(mapError);
      return hub.modules
        .install(pkg, { source: 'registry', approve, actor: actor(req) })
        .catch(mapError);
    },
  );

  /** Upload a package zip: installs it, or upgrades the installed module with the same id. */
  app.post(
    '/modules/upload',
    { ...admin, schema: { querystring: z.object({ approve: z.enum(['0', '1']).default('0') }) } },
    async (req) => {
      if (!Buffer.isBuffer(req.body))
        throw new HttpError(415, 'package_invalid', 'Send the module zip as application/zip.');
      const pkg = (() => {
        try {
          return readPackage(new Uint8Array(req.body));
        } catch (err) {
          mapError(err);
        }
      })();
      const opts = {
        source: 'upload' as const,
        approve: req.query.approve === '1',
        actor: actor(req),
      };
      const upgrade = hub.modules.get(pkg.manifest.id) !== undefined;
      const view: ModuleView = await (
        upgrade ? hub.modules.upgrade(pkg, opts) : hub.modules.install(pkg, opts)
      ).catch(mapError);
      return { ...view, operation: upgrade ? 'upgrade' : 'install' };
    },
  );

  app.post(
    '/modules/:id/upgrade',
    {
      ...admin,
      schema: {
        params: Id,
        body: z.object({
          version: z.string().max(50).optional(),
          approve: z.boolean().default(false),
        }),
      },
    },
    async (req) => {
      const { pkg, approve } = await fromRegistry(
        req.params.id,
        req.body.version,
        req.body.approve,
      ).catch(mapError);
      return hub.modules
        .upgrade(pkg, { source: 'registry', approve, actor: actor(req) })
        .catch(mapError);
    },
  );

  const simple = ['approve', 'enable', 'disable', 'restart', 'rollback'] as const;
  for (const op of simple) {
    app.post(`/modules/:id/${op}`, { ...admin, schema: { params: Id } }, (req) =>
      hub.modules[op](req.params.id, actor(req)).catch(mapError),
    );
  }

  app.delete(
    '/modules/:id',
    {
      ...admin,
      schema: { params: Id, querystring: z.object({ export: z.enum(['0', '1']).default('0') }) },
    },
    (req) =>
      hub.modules
        .uninstall(req.params.id, { exportData: req.query.export === '1', actor: actor(req) })
        .catch(mapError),
  );

  app.put(
    '/modules/:id/settings',
    { ...admin, schema: { params: Id, body: z.record(z.string(), z.unknown()) } },
    (req) => hub.modules.updateSettings(req.params.id, req.body, actor(req)).catch(mapError),
  );

  app.get(
    '/modules/:id/logs',
    {
      ...admin,
      schema: {
        params: Id,
        querystring: z.object({
          level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
          before: z.coerce.number().int().positive().optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      },
    },
    async (req) => {
      const levels = { debug: 10, info: 20, warn: 30, error: 40 } as const;
      const conds: SQL[] = [eq(moduleLogs.moduleId, req.params.id)];
      if (req.query.level) conds.push(gte(moduleLogs.level, levels[req.query.level]));
      if (req.query.before) conds.push(lt(moduleLogs.id, req.query.before));
      const limit = req.query.limit ?? 200;
      const rows = await db
        .select()
        .from(moduleLogs)
        .where(and(...conds))
        .orderBy(desc(moduleLogs.id))
        .limit(limit + 1);
      const more = rows.length > limit;
      if (more) rows.pop();
      const name = { 10: 'debug', 20: 'info', 30: 'warn', 40: 'error' } as Record<number, string>;
      return {
        items: rows.map((r) => ({ ...r, level: name[r.level] ?? 'info' })),
        next: more ? (rows.at(-1)?.id ?? null) : null,
      };
    },
  );

  // ---- jobs ------------------------------------------------------------------------------

  app.get(
    '/jobs',
    {
      ...admin,
      schema: {
        querystring: z.object({
          owner: z.string().max(60).optional(),
          state: z
            .enum(['queued', 'active', 'retry', 'completed', 'failed', 'cancelled'])
            .optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      },
    },
    async (req) => ({
      items: await hub.jobs.list({
        ...(req.query.owner ? { owner: req.query.owner } : {}),
        ...(req.query.state ? { states: [req.query.state] } : {}),
        ...(req.query.limit ? { limit: req.query.limit } : {}),
      }),
    }),
  );

  app.post(
    '/jobs/:id/cancel',
    { ...admin, schema: { params: z.object({ id: z.string().max(100) }) } },
    async (req) => {
      if (!(await hub.jobs.cancel(req.params.id))) {
        throw new HttpError(
          409,
          'job_not_cancellable',
          "That job already finished or doesn't exist.",
        );
      }
      return { cancelled: true };
    },
  );
};
