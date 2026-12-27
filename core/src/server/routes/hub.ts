import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ActionError, type ActionActor } from '../../hub/actions.js';
import { ContributionError } from '../../hub/contributions.js';
import type { AppDeps } from '../app.js';
import { forbidden, HttpError } from '../errors.js';

const ACTION_STATUS = {
  not_found: 404,
  forbidden: 403,
  unavailable: 409,
  invalid: 400,
  bad_confirmation: 409,
} as const;
const CONTRIB_STATUS = { not_found: 404, unavailable: 409, failed: 502 } as const;

function mapError(err: unknown): never {
  if (err instanceof ActionError)
    throw new HttpError(ACTION_STATUS[err.code], `action_${err.code}`, err.message);
  if (err instanceof ContributionError)
    throw new HttpError(CONTRIB_STATUS[err.code], `module_${err.code}`, err.message);
  throw err;
}

const Key = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/, 'Expected <module>.<id>'),
});

/** What an element passes to `context.load`: a JSON object of a few short strings. */
const LoadParams = z.string().max(8000).optional();
const LoadParamsObject = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/), z.string().max(300))
  .refine((o) => Object.keys(o).length <= 10);

function loadParams(raw: string | undefined): Record<string, string> {
  if (raw === undefined) return {};
  try {
    return LoadParamsObject.parse(JSON.parse(raw));
  } catch {
    throw new HttpError(
      400,
      'invalid_request',
      'params must be a JSON object of at most 10 strings of up to 300 characters.',
    );
  }
}

/** Actions, widget/page/integration registries and search (ARCHITECTURE §5.6, §7). */
export const hubRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const actor = (req: FastifyRequest): ActionActor => ({
    type: 'user',
    id: req.auth!.user.id,
    role: req.auth!.user.role,
    name: req.auth!.user.username,
    ip: req.ip,
  });
  const user = (req: FastifyRequest) => ({
    type: 'user' as const,
    id: req.auth!.user.id,
    role: req.auth!.user.role,
    name: req.auth!.user.username,
  });

  /** Home status, what's next and the drive, for the caller's phone widget. */
  app.get('/glance', { config: { access: 'user' } }, (req) => hub.glance.forUser(user(req)));

  app.get('/actions', { config: { access: 'user' } }, async () => ({ items: hub.actions.list() }));

  app.post(
    '/actions/:key/run',
    {
      // Which actions a viewer may run is the action's own `access` (ActionService.run).
      config: { access: 'user' },
      schema: {
        params: Key,
        body: z
          .object({
            target: z.string().max(220).nullish(),
            params: z.record(z.string(), z.unknown()).optional(),
            confirmToken: z.string().max(100).optional(),
            via: z.enum(['api', 'widget', 'device', 'search']).optional(),
          })
          .default({}),
      },
    },
    (req) => hub.actions.run(actor(req), req.params.key, req.body).catch(mapError),
  );

  app.get(
    '/actions/log',
    {
      config: { access: 'admin' },
      schema: {
        querystring: z.object({
          action: z.string().max(100).optional(),
          before: z.coerce.number().int().positive().optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
      },
    },
    async (req) => ({
      items: await hub.actions.log({
        ...(req.query.action ? { actionId: req.query.action } : {}),
        ...(req.query.before ? { before: req.query.before } : {}),
        ...(req.query.limit ? { limit: req.query.limit } : {}),
      }),
    }),
  );

  app.get('/widgets', { config: { access: 'user' } }, async () => ({
    items: hub.contributions.widgets(),
  }));
  app.get('/device-sections', { config: { access: 'user' } }, async () => ({
    items: hub.contributions.deviceSections(),
  }));

  // Module columns in the Devices list, with their cells for every device.
  app.get('/device-columns', { config: { access: 'user' } }, async (req) => {
    const columns = hub.contributions.deviceColumns();
    if (!columns.length) return { columns, cells: {}, failed: [] };
    const devices = (await hub.devices.list()).map((d) => ({
      id: d.id,
      typeId: d.typeId ?? null,
      agentId: d.agentId ?? null,
    }));
    return { columns, ...(await hub.contributions.deviceColumnData(devices, user(req))) };
  });

  // A device section's data on one device (its module's provider, as the signed-in user).
  app.get(
    '/device-sections/:key/data',
    {
      config: { access: 'user' },
      schema: {
        params: Key,
        querystring: z.object({ deviceId: z.coerce.number().int().positive(), params: LoadParams }),
      },
    },
    async (req) => {
      const params = loadParams(req.query.params);
      const d = await hub.devices.get(req.query.deviceId);
      if (!d)
        throw new HttpError(404, 'device_not_found', `Device ${req.query.deviceId} doesn't exist.`);
      const target = { id: d.id, typeId: d.typeId ?? null, agentId: d.agentId ?? null };
      return {
        data: await hub.contributions
          .deviceSectionData(req.params.key, target, user(req), params)
          .catch(mapError),
      };
    },
  );

  /** For the widget settings editor: whoever may edit some board. */
  const editors = {
    config: { access: 'user' as const },
    preValidation: async (req: FastifyRequest) => {
      if (!(await hub.boards.editsAny(req.auth!.user))) throw forbidden();
    },
  };

  // The integrations a widget can be bound to, by name only (GET /integrations is for admins).
  app.get('/integration-choices', editors, async () => ({
    items: (await hub.integrations.list()).map(({ id, name, type }) => ({ id, name, type })),
  }));

  // A settings lookup (x-colony-lookup), for the widget settings editor.
  app.get(
    '/lookups/:key',
    {
      ...editors,
      schema: { params: Key, querystring: z.object({ q: z.string().max(200).default('') }) },
    },
    async (req) => ({
      items: await hub.contributions.lookup(req.params.key, req.query.q, user(req)).catch(mapError),
    }),
  );

  // Pages marked `admin` (tools such as bulk import) aren't listed for viewers.
  app.get('/pages', { config: { access: 'user' } }, async (req) => ({
    items: hub.contributions.pages().filter((p) => !p.admin || req.auth!.user.role === 'admin'),
  }));
  // A page's data (manifest pages[].data), as the signed-in user; refreshed by the page.
  app.get(
    '/pages/:key/data',
    {
      config: { access: 'user' },
      schema: { params: Key, querystring: z.object({ params: LoadParams }) },
    },
    async (req) => ({
      data: await hub.contributions
        .pageData(
          req.params.key,
          { role: req.auth!.user.role === 'admin' ? 'admin' : 'viewer', actor: user(req) },
          loadParams(req.query.params),
        )
        .catch(mapError),
    }),
  );
  app.get('/integration-types', { config: { access: 'user' } }, async () => ({
    items: hub.contributions.integrationTypes(),
  }));

  // Runs a provider with any options: admins only (boards get data over the live hub).
  app.post(
    '/widgets/:key/data',
    {
      config: { access: 'admin' },
      schema: {
        params: Key,
        body: z.object({
          widgetId: z.string().min(1).max(100),
          options: z.record(z.string(), z.unknown()).default({}),
        }),
      },
    },
    async (req) => ({
      data: await hub.contributions
        .widgetData(req.params.key, req.body.options as never, {
          widgetId: req.body.widgetId,
          actor: user(req),
        })
        .catch(mapError),
    }),
  );

  // What a widget on a board asks its provider for itself (`context.load`): the item's stored
  // options and integration, as the signed-in user.
  app.get(
    '/widget-items/:board/:item/data',
    {
      config: { access: 'user' },
      schema: {
        params: z.object({
          board: z.coerce.number().int().positive(),
          item: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        }),
        querystring: z.object({ params: LoadParams }),
      },
    },
    async (req) => {
      if ((await hub.boards.levelOf(req.params.board, req.auth!.user)) === 'none')
        throw new HttpError(404, 'module_not_found', "That widget isn't on this board.");
      return {
        data: await hub
          .widgetItemData(req.params.board, req.params.item, {
            actor: user(req),
            params: loadParams(req.query.params),
          })
          .catch(mapError),
      };
    },
  );

  /**
   * Ctrl/Cmd+K. Core providers (boards; devices; for admins also actions and integrations)
   * and module providers, which get CONTRIBUTION_LIMITS.searchBudgetMs between them.
   * Actions carry what the palette needs to run them: their params schema and whether
   * they ask for confirmation (the run itself goes through POST /actions/:key/run).
   */
  app.get(
    '/search',
    {
      config: { access: 'user' },
      schema: { querystring: z.object({ q: z.string().min(1).max(200) }) },
    },
    async (req) => {
      const q = req.query.q.trim();
      const lower = q.toLowerCase();
      const has = (...xs: (string | null | undefined)[]) =>
        xs.some((x) => x?.toLowerCase().includes(lower));
      const admin = req.auth!.user.role === 'admin';
      const [boards, playlists, devices, modules, integrations] = await Promise.all([
        hub.boards.listFor(req.auth!.user),
        hub.playlists.listFor(req.auth!.user),
        hub.devices.list({ q }),
        hub.contributions.search(q, user(req)),
        admin ? hub.integrations.list() : Promise.resolve([]),
      ]);
      const actions = admin
        ? hub.actions
            .list()
            .filter(
              (a) =>
                a.available &&
                !a.hidden &&
                a.target === 'none' &&
                has(a.name, a.description, a.key),
            )
            .slice(0, 10)
            .map((a) => ({
              kind: 'action' as const,
              title: a.name,
              subtitle: a.moduleName,
              actionId: a.key,
              confirm: Boolean(a.confirm),
              ...(a.paramsSchema ? { paramsSchema: a.paramsSchema } : {}),
              ...(a.icon ? { icon: a.icon } : {}),
            }))
        : [];
      return {
        items: [
          ...boards
            .filter((b) => has(b.name, b.slug))
            .slice(0, 10)
            .map((b) => ({
              kind: 'board' as const,
              title: b.name,
              href: b.isDefault ? '/' : `/b/${b.slug}`,
              ...(b.icon ? { icon: b.icon } : {}),
            })),
          ...playlists
            .filter((p) => p.items.length && has(p.name))
            .slice(0, 10)
            .map((p) => ({ kind: 'playlist' as const, title: p.name, href: `/play/${p.id}` })),
          ...actions,
          ...devices.slice(0, 20).map((d) => ({
            kind: 'device' as const,
            title: d.name,
            ...(d.address ? { subtitle: d.address } : {}),
            href: `/devices/${d.id}`,
            ...(d.icon ? { icon: d.icon } : {}),
          })),
          ...integrations
            .filter((i) => has(i.name, i.typeName))
            .slice(0, 10)
            .map((i) => ({
              kind: 'integration' as const,
              title: i.name,
              subtitle: i.typeName,
              href: '/admin/integrations',
            })),
          ...modules.map((m) => ({ kind: 'module' as const, ...m })),
        ],
      };
    },
  );
};
