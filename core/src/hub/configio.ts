import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import type { ModuleManager } from '../modules/manager.js';
import { CORE_VERSION } from '../version.js';
import type { AppearanceService } from './appearance.js';
import { Background, BoardTheme } from './appearance.js';
import { BoardOptions } from './boards.js';
import type { BoardService } from './boards.js';
import type { DeviceService } from './devices.js';
import type { IntegrationService } from './integrations.js';
import { PLAYLIST_LIMITS, type PlaylistService } from './playlists.js';

/**
 * Config as code (SPEC "export and import the full setup … minus secrets", ARCHITECTURE
 * §5.14). The YAML holds appearance and saved themes, devices, integrations (non-secret
 * fields), module settings (non-secret fields), boards and playlists. Import merges by name (devices,
 * integrations, themes, playlists) or slug (boards): it adds and updates, never deletes, keeps the secrets
 * already stored, and links things to each other through the `ref`s in the file.
 */

export const CONFIG_FORMAT = 1;
export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;

const Ref = z.string().max(40);
const Name = z.string().trim().min(1).max(100);

const FileSchema = z.object({
  colony: z.literal(CONFIG_FORMAT, { message: 'This is not a Colony export (format 1).' }),
  exportedAt: z.string().optional(),
  coreVersion: z.string().optional(),
  appearance: z
    .object({
      mode: z.enum(['dark', 'light', 'auto']).optional(),
      dark: z.string().max(40).optional(),
      light: z.string().max(40).optional(),
      customCss: z.string().max(65_536).optional(),
    })
    .optional(),
  themes: z
    .array(z.object({ ref: Ref, name: z.string().trim().min(1).max(60), tokens: z.unknown() }))
    .max(100)
    .default([]),
  devices: z
    .array(
      z.object({
        ref: Ref,
        name: Name,
        address: z.string().max(255).nullish(),
        icon: z.string().max(200).nullish(),
        tags: z.array(z.string()).max(30).optional(),
        parent: Ref.nullish(),
        type: z.string().max(100).nullish(),
        fields: z.record(z.string(), z.unknown()).optional(),
        notes: z.string().max(10_000).nullish(),
      }),
    )
    .max(5000)
    .default([]),
  integrations: z
    .array(
      z.object({
        ref: Ref,
        name: Name,
        type: z.string().max(120),
        config: z.record(z.string(), z.unknown()).default({}),
        device: Ref.nullish(),
      }),
    )
    .max(1000)
    .default([]),
  modules: z
    .record(
      z.string().max(64),
      z.object({
        version: z.string().max(40).optional(),
        settings: z.record(z.string(), z.unknown()),
      }),
    )
    .default({}),
  boards: z
    .array(
      z.object({
        slug: z.string().max(40),
        name: z.string().trim().min(1).max(60),
        icon: z.string().max(500).nullish(),
        public: z.boolean().optional(),
        /** Accounts aren't in the file, so on a new Colony only admins see it at first. */
        restricted: z.boolean().optional(),
        default: z.boolean().optional(),
        options: BoardOptions.optional(),
        theme: BoardTheme.nullish(),
        background: Background.nullish(),
        customCss: z.string().max(65_536).optional(),
        items: z.array(z.record(z.string(), z.unknown())).max(1000).default([]),
      }),
    )
    .max(200)
    .default([]),
  playlists: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(PLAYLIST_LIMITS.name),
        boards: z
          .array(
            z.object({
              board: z.string().max(40),
              seconds: z
                .number()
                .int()
                .min(PLAYLIST_LIMITS.minSeconds)
                .max(PLAYLIST_LIMITS.maxSeconds),
            }),
          )
          .min(1)
          .max(PLAYLIST_LIMITS.items),
      }),
    )
    .max(PLAYLIST_LIMITS.playlists)
    .default([]),
});
export type ConfigFile = z.infer<typeof FileSchema>;

export type ImportAction = 'create' | 'update' | 'skip' | 'error';
export interface ImportStep {
  kind: 'appearance' | 'theme' | 'device' | 'integration' | 'module' | 'board' | 'playlist';
  name: string;
  action: ImportAction;
  /** Why it's skipped or failed, or what to do next (e.g. "add its password"). */
  note?: string;
}

export class ConfigError extends Error {
  readonly code = 'invalid';
}

type Actor = { actorType: 'user'; actorId: string };

export interface ConfigDeps {
  db: Db;
  boards: BoardService;
  playlists: PlaylistService;
  devices: DeviceService;
  integrations: IntegrationService;
  appearance: AppearanceService;
  modules: ModuleManager;
}

const lower = (s: string) => s.trim().toLowerCase();
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class ConfigService {
  constructor(private readonly d: ConfigDeps) {}

  // ---- export ------------------------------------------------------------------------------

  async export(actor: Actor): Promise<string> {
    const { boards, devices, integrations, appearance, modules } = this.d;
    const look = await appearance.get();
    const custom = look.themes.filter((t) => !t.builtIn);
    const themeRef = (id: string | null | undefined) =>
      id && custom.some((t) => t.id === id) ? `theme-${id}` : id;
    const devs = await devices.list();
    const ints = await integrations.list();
    const boardDocs = [];
    for (const s of await boards.list()) {
      const b = await boards.get(s.id);
      if (b) boardDocs.push(b);
    }

    const slugOf = new Map(boardDocs.map((b) => [b.id, b.slug]));
    const lists = await this.d.playlists.list();

    const file: ConfigFile = {
      colony: CONFIG_FORMAT,
      exportedAt: new Date().toISOString(),
      coreVersion: CORE_VERSION,
      appearance: {
        mode: look.mode,
        dark: themeRef(look.dark)!,
        light: themeRef(look.light)!,
        customCss: look.customCss,
      },
      themes: custom.map((t) => ({ ref: `theme-${t.id}`, name: t.name, tokens: t.tokens })),
      devices: devs.map((d) => ({
        ref: `device-${d.id}`,
        name: d.name,
        address: d.address,
        icon: d.icon,
        tags: d.tags,
        parent: d.parentId ? `device-${d.parentId}` : null,
        type: d.typeId,
        fields: d.fields as Record<string, unknown>,
        notes: d.notes,
      })),
      integrations: ints.map((i) => ({
        ref: `integration-${i.id}`,
        name: i.name,
        type: i.type,
        config: i.config,
        device: i.deviceId ? `device-${i.deviceId}` : null,
      })),
      modules: Object.fromEntries(
        modules.list().map((m) => [m.id, { version: m.version, settings: m.settings }]),
      ),
      boards: boardDocs.map((b) => ({
        slug: b.slug,
        name: b.name,
        icon: b.icon,
        public: b.public,
        restricted: b.restricted,
        default: b.isDefault,
        options: b.options,
        theme: b.theme ? { ...b.theme, use: themeRef(b.theme.use) ?? b.theme.use } : null,
        background: b.background,
        customCss: b.customCss,
        items: b.items.map(({ effective: _e, integrationId, ...it }) => ({
          ...it,
          integration: integrationId ? `integration-${integrationId}` : null,
        })),
      })),
      // One whose boards are all gone has nothing to say (and an import would refuse it).
      playlists: lists
        .filter((p) => p.items.length)
        .map((p) => ({
          name: p.name,
          boards: p.items.map((i) => ({ board: slugOf.get(i.boardId)!, seconds: i.seconds })),
        })),
    };
    await recordActivity(this.d.db, {
      ...actor,
      action: 'config.export',
      result: 'ok',
      details: {
        boards: file.boards.length,
        devices: file.devices.length,
        integrations: file.integrations.length,
      },
    });
    return (
      `# Colony configuration export. Secrets (passwords, tokens, keys) are not included.\n` +
      `# Import it in Admin → Backups → Configuration.\n` +
      stringify(file, { lineWidth: 0 })
    );
  }

  // ---- import ------------------------------------------------------------------------------

  /** Read and check a file; throws ConfigError with a message for people. */
  read(text: string): ConfigFile {
    if (Buffer.byteLength(text) > IMPORT_MAX_BYTES)
      throw new ConfigError('The file is larger than 4 MB.');
    let raw: unknown;
    try {
      // No aliases (they can blow up in size) and plain string keys only.
      raw = parse(text, { maxAliasCount: 0, stringKeys: true, prettyErrors: true });
    } catch (err) {
      throw new ConfigError(`This is not valid YAML: ${message(err).split('\n')[0]}`);
    }
    const r = FileSchema.safeParse(raw);
    if (!r.success) {
      const i = r.error.issues[0]!;
      throw new ConfigError(`${i.path.join('.') || 'The file'}: ${i.message}`);
    }
    return r.data;
  }

  /** What an import would do (apply = false) or did (apply = true), step by step. */
  async import(text: string, apply: boolean, actor: Actor): Promise<ImportStep[]> {
    const file = this.read(text);
    const steps: ImportStep[] = [];
    const { boards, devices, integrations, appearance, modules } = this.d;

    // Themes, by name.
    const themeIds = new Map<string, string>();
    const look = await appearance.get();
    for (const t of file.themes) {
      const same = look.themes.find((x) => !x.builtIn && lower(x.name) === lower(t.name));
      const step: ImportStep = { kind: 'theme', name: t.name, action: same ? 'update' : 'create' };
      steps.push(step);
      if (same) themeIds.set(t.ref, same.id);
      if (!apply) continue;
      try {
        const tokens = t.tokens as never;
        if (same) await appearance.updateTheme(same.id, { tokens }, actor);
        else
          themeIds.set(t.ref, (await appearance.createTheme({ name: t.name, tokens }, actor)).id);
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }
    const theme = (ref: string | null | undefined) => (ref ? (themeIds.get(ref) ?? ref) : ref);
    if (file.appearance) {
      const step: ImportStep = { kind: 'appearance', name: 'Appearance', action: 'update' };
      steps.push(step);
      if (apply) {
        try {
          const a = file.appearance;
          await appearance.update(
            {
              ...(a.mode ? { mode: a.mode } : {}),
              ...(a.dark ? { dark: theme(a.dark)! } : {}),
              ...(a.light ? { light: theme(a.light)! } : {}),
              ...(a.customCss !== undefined ? { customCss: a.customCss } : {}),
            },
            actor,
          );
        } catch (err) {
          Object.assign(step, { action: 'error', note: message(err) });
        }
      }
    }

    // Devices, by name; parents once they all exist.
    const deviceIds = new Map<string, number>();
    const existingDevices = await devices.list();
    for (const d of file.devices) {
      const same = existingDevices.find((x) => lower(x.name) === lower(d.name));
      const step: ImportStep = { kind: 'device', name: d.name, action: same ? 'update' : 'create' };
      steps.push(step);
      if (same) deviceIds.set(d.ref, same.id);
      if (!apply) continue;
      const input = {
        name: d.name,
        address: d.address ?? null,
        icon: d.icon ?? null,
        tags: d.tags ?? [],
        typeId: d.type ?? null,
        ...(d.fields ? { fields: d.fields } : {}),
        notes: d.notes ?? null,
      };
      try {
        if (same) await devices.update(same.id, input, actor);
        else deviceIds.set(d.ref, (await devices.create(input, actor)).id);
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }
    if (apply) {
      for (const d of file.devices) {
        const id = deviceIds.get(d.ref);
        if (!id || d.parent === undefined) continue;
        const parentId = d.parent ? (deviceIds.get(d.parent) ?? null) : null;
        try {
          await devices.update(id, { parentId }, actor);
        } catch (err) {
          const step = steps.find((s) => s.kind === 'device' && s.name === d.name);
          if (step) Object.assign(step, { note: `Parent not set: ${message(err)}` });
        }
      }
    }

    // Integrations, by type and name. Secrets aren't in the file: new ones need them added.
    const integrationIds = new Map<string, number>();
    const existingInts = await integrations.list();
    for (const i of file.integrations) {
      const same = existingInts.find((x) => x.type === i.type && lower(x.name) === lower(i.name));
      const step: ImportStep = {
        kind: 'integration',
        name: i.name,
        action: same ? 'update' : 'create',
      };
      steps.push(step);
      if (same) integrationIds.set(i.ref, same.id);
      if (!apply) continue;
      const deviceId = i.device ? (deviceIds.get(i.device) ?? null) : null;
      try {
        if (same) {
          await integrations.update(same.id, { config: i.config, deviceId }, actor);
        } else {
          const made = await integrations.create(
            { type: i.type, name: i.name, config: i.config, deviceId },
            actor,
          );
          integrationIds.set(i.ref, made.id);
          if (Object.keys(made.secrets).length)
            step.note = 'Add its secrets in Admin → Integrations.';
        }
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }

    // Module settings: installed modules only; stored secrets are kept.
    const installed = new Map(modules.list().map((m) => [m.id, m]));
    for (const [id, m] of Object.entries(file.modules)) {
      const mod = installed.get(id);
      if (!mod) {
        steps.push({
          kind: 'module',
          name: id,
          action: 'skip',
          note: 'Not installed here. Install it, then import again.',
        });
        continue;
      }
      const step: ImportStep = { kind: 'module', name: mod.name, action: 'update' };
      steps.push(step);
      if (!apply) continue;
      try {
        // Secret fields are left out, so the stored values stay.
        const settings = { ...m.settings };
        for (const k of Object.keys(mod.secretSettings)) delete settings[k];
        await modules.updateSettings(id, settings, actor);
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }

    // Boards, by slug.
    for (const b of file.boards) {
      const same = await boards.get(b.slug);
      const step: ImportStep = { kind: 'board', name: b.name, action: same ? 'update' : 'create' };
      steps.push(step);
      if (!apply) continue;
      try {
        const doc = same ?? (await boards.create({ name: b.name, slug: b.slug }, actor));
        const updated = await boards.update(
          doc.id,
          {
            name: b.name,
            icon: b.icon ?? null,
            ...(b.public !== undefined ? { public: b.public } : {}),
            ...(b.default ? { isDefault: true as const } : {}),
            ...(b.options ? { options: b.options } : {}),
            theme: b.theme ? { ...b.theme, use: theme(b.theme.use) ?? null } : null,
            background: b.background ?? null,
            customCss: b.customCss ?? '',
          },
          actor,
        );
        // Before the content goes in. An import only ever closes a board: opening one to
        // everyone is done where its access is shown.
        if (b.restricted && !updated.restricted) {
          const { users } = await boards.access(doc.id);
          await boards.setAccess(
            doc.id,
            {
              restricted: true,
              grants: users.flatMap((u) => (u.level ? [{ userId: u.id, level: u.level }] : [])),
            },
            actor,
          );
        }
        const items = b.items.map(({ integration, ...it }) => ({
          ...it,
          integrationId:
            typeof integration === 'string' ? (integrationIds.get(integration) ?? null) : null,
        }));
        await boards.saveContent(
          doc.id,
          {
            revision: updated.revision,
            items,
            ...(b.options?.customLayouts ? { customLayouts: b.options.customLayouts } : {}),
            summary: 'Imported',
          },
          actor,
        );
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }

    // Playlists, by name, once their boards exist.
    const existingLists = file.playlists.length ? await this.d.playlists.list() : [];
    const boardIds = new Map((await boards.list()).map((b) => [b.slug, b.id]));
    for (const p of file.playlists) {
      const same = existingLists.find((x) => lower(x.name) === lower(p.name));
      const step: ImportStep = {
        kind: 'playlist',
        name: p.name,
        action: same ? 'update' : 'create',
      };
      steps.push(step);
      if (!apply) continue;
      try {
        const input = {
          name: p.name,
          items: p.boards.flatMap((i) => {
            const boardId = boardIds.get(i.board);
            return boardId ? [{ boardId, seconds: i.seconds }] : [];
          }),
        };
        if (!input.items.length) throw new Error('None of its boards exist here.');
        if (same) await this.d.playlists.update(same.id, input, actor);
        else await this.d.playlists.create(input, actor);
      } catch (err) {
        Object.assign(step, { action: 'error', note: message(err) });
      }
    }

    if (apply) {
      await recordActivity(this.d.db, {
        ...actor,
        action: 'config.import',
        result: steps.some((s) => s.action === 'error') ? 'error' : 'ok',
        details: {
          created: steps.filter((s) => s.action === 'create').length,
          updated: steps.filter((s) => s.action === 'update').length,
          failed: steps.filter((s) => s.action === 'error').length,
        },
      });
    }
    return steps;
  }
}
