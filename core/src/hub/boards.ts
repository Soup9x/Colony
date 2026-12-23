import { randomUUID } from 'node:crypto';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { and, asc, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  boardColumns,
  checkLayout,
  effectiveLayouts,
  MAX_COLUMNS,
  MAX_ITEM_HEIGHT,
  MAX_ITEMS,
  MAX_ROWS,
  MIN_COLUMNS,
  nextPosition,
  type Breakpoint,
  type Pos,
} from '@colony/sdk/board';
import { integrationHosts } from '@colony/sdk';
import { recordActivity, type ActivityEntry } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import {
  boardAccess,
  boardItems,
  boardRevisions,
  boards,
  integrations,
  users,
} from '../db/schema/index.js';
import type { WidgetType } from './contributions.js';
import { ICON_REF } from '../icons/icons.js';
import { Background, BoardTheme } from './appearance.js';
import type { EventBus } from './events.js';
import { timedRegExp } from '../modules/schemaRegExp.js';

/**
 * Boards (ARCHITECTURE §7): metadata, and content (items + layouts) saved as one document
 * with optimistic concurrency. Every change bumps `revision` and keeps a snapshot, so the
 * last REVISIONS_KEPT states can be restored.
 */

export const REVISIONS_KEPT = 100;

export class BoardError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'conflict' | 'last_board',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Actor = Pick<ActivityEntry, 'actorType' | 'actorId'>;
export type BoardRow = typeof boards.$inferSelect;
type ItemRow = typeof boardItems.$inferSelect;

// ---- input schemas -----------------------------------------------------------------------

const PosSchema = z.object({
  x: z.number().int().min(0).max(MAX_COLUMNS),
  y: z.number().int().min(0).max(MAX_ROWS),
  w: z.number().int().min(1).max(MAX_COLUMNS),
  h: z.number().int().min(1).max(MAX_ITEM_HEIGHT),
});

/** `di:plex.svg`, an upload or an http(s) URL (see icons/icons.ts). */
const IconRef = z
  .string()
  .max(500)
  .regex(ICON_REF, 'Pick an icon from the library, upload one or use an http(s) URL.');

export const Appearance = z
  .object({
    showTitle: z.boolean(),
    icon: IconRef.nullable(),
    iconSize: z.enum(['sm', 'md', 'lg']),
    card: z.enum(['solid', 'transparent']),
    border: z.boolean(),
    /** CSS color (#rgb, #rrggbb, #rrggbbaa) or null for the theme accent. */
    accent: z
      .string()
      .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i, 'Use a hex color like #4f8cff.')
      .nullable(),
    badge: z.enum(['dot', 'pill', 'none']),
  })
  .partial()
  .strict();

const jsonSize = (max: number) => (v: unknown) => JSON.stringify(v ?? null).length <= max;

export const ItemInput = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Item ids are 1–64 letters, digits, _ or -.'),
    parentId: z.string().max(64).nullable().default(null),
    kind: z.enum(['widget', 'section']),
    widget: z
      .string()
      .regex(/^[a-z][a-z0-9-]*\.[a-z][a-zA-Z0-9-]*$/, 'Widget keys look like "module.widget".')
      .nullish(),
    title: z.string().trim().max(100).nullish(),
    options: z
      .record(z.string(), z.unknown())
      .default({})
      .refine(jsonSize(32_768), 'Widget options are limited to 32 KB.'),
    appearance: Appearance.default({}),
    layout: z.object({ lg: PosSchema, md: PosSchema.optional(), sm: PosSchema.optional() }),
    collapsed: z.boolean().default(false),
    /** Widgets only: the integration it's bound to (one of the widget's integrationTypes). */
    integrationId: z.number().int().positive().nullable().default(null),
  })
  .superRefine((it, ctx) => {
    if (it.kind === 'widget' && !it.widget) {
      ctx.addIssue({ code: 'custom', message: 'A widget item needs its widget key.' });
    }
    if (it.kind === 'section' && it.widget) {
      ctx.addIssue({ code: 'custom', message: "A section can't be a widget." });
    }
  });
export type ItemInput = z.input<typeof ItemInput>;
export type BoardItem = z.output<typeof ItemInput>;

export const BoardOptions = z
  .object({
    /** Browser tab title. Default: the board name. */
    title: z.string().trim().max(100).nullable(),
    /** Icon reference (Phase 3.6) or URL. */
    favicon: IconRef.nullable(),
    columns: z.number().int().min(MIN_COLUMNS).max(MAX_COLUMNS),
    header: z.boolean(),
    clock: z.boolean(),
    /** Breakpoints whose layouts were edited by hand (otherwise generated from lg). */
    customLayouts: z.array(z.enum(['md', 'sm'])).max(2),
  })
  .partial()
  .strict();
export type BoardOptions = z.infer<typeof BoardOptions>;

const Slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and dashes.')
  .max(40);

export const BoardCreate = z.object({
  name: z.string().trim().min(1).max(60),
  slug: Slug.optional(),
  icon: IconRef.nullish(),
});

/** Who may see and change a board; replaces what was set before. */
export const BoardAccessInput = z
  .object({
    restricted: z.boolean(),
    grants: z
      .array(z.object({ userId: z.uuid(), level: z.enum(['view', 'edit']) }).strict())
      .max(500),
  })
  .strict();

/**
 * What someone who may edit a board, but isn't an admin, can change with PATCH. The rest
 * decides who sees the board (public, address, default) or reaches past it (custom CSS runs
 * in the page of every admin who opens the board).
 */
export const EDITOR_PATCH_KEYS: ReadonlySet<string> = new Set([
  'name',
  'icon',
  'options',
  'theme',
  'background',
  'revision',
]);

export const BoardPatch = z
  .object({
    name: z.string().trim().min(1).max(60),
    slug: Slug,
    icon: IconRef.nullable(),
    isDefault: z.literal(true),
    public: z.boolean(),
    options: BoardOptions,
    /** Theme override (see hub/appearance.ts); null = the global theme. */
    theme: BoardTheme.nullable(),
    background: Background.nullable(),
    customCss: z.string().max(65_536),
    /** If given, the update is refused when someone else changed the board since. */
    revision: z.number().int().positive(),
  })
  .partial()
  .strict();
export type BoardPatch = z.infer<typeof BoardPatch>;

// ---- views -------------------------------------------------------------------------------

export interface BoardSummary {
  id: number;
  slug: string;
  name: string;
  icon: string | null;
  isDefault: boolean;
  public: boolean;
  /** Only admins and people given access see it. */
  restricted: boolean;
  revision: number;
  updatedAt: Date;
}

export interface BoardDoc extends BoardSummary {
  options: BoardOptions;
  theme: BoardTheme | null;
  background: Background | null;
  customCss: string;
  columns: Record<Breakpoint, number>;
  items: (BoardItem & { effective: Record<Breakpoint, Pos> })[];
}

const summary = (b: BoardRow): BoardSummary => ({
  id: b.id,
  slug: b.slug,
  name: b.name,
  icon: b.icon,
  isDefault: b.isDefault,
  public: b.public,
  restricted: b.restricted,
  revision: b.revision,
  updatedAt: b.updatedAt,
});

const toItem = (r: ItemRow): BoardItem => ({
  id: r.id,
  parentId: r.parentId,
  kind: r.kind,
  widget: r.widget,
  title: r.title,
  options: r.options,
  appearance: r.appearance as BoardItem['appearance'],
  layout: r.layout as BoardItem['layout'],
  collapsed: r.collapsed,
  integrationId: r.integrationId,
});

export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 34)
    .replace(/-+$/, '');
  return ambiguousSlug(s) ? `board-${s}` : s || 'board';
}

/**
 * A widget's options as a signed-out visitor of a public board may see them: without the
 * fields its `optionsSchema` marks `"x-colony-private": true` (a calendar's secret address).
 * The widget's data is fetched by the core with the full options, so it still works.
 */
export function publicOptions<T extends Record<string, unknown>>(
  options: T,
  schema: Record<string, unknown> | undefined,
): T {
  const props = schema?.properties;
  if (!props || typeof props !== 'object') return options;
  const hidden = Object.entries(props as Record<string, unknown>)
    .filter(([, p]) => (p as Record<string, unknown> | null)?.['x-colony-private'] === true)
    .map(([k]) => k);
  if (!hidden.some((k) => k in options)) return options;
  return Object.fromEntries(Object.entries(options).filter(([k]) => !hidden.includes(k))) as T;
}

/** `/boards/:ref` reads digits as an id and "default" as the default board. */
export function ambiguousSlug(slug: string): boolean {
  return slug === 'default' || /^\d+$/.test(slug);
}
const AMBIGUOUS = 'An address needs a letter and can\'t be "default".';

/** The signed-in user a board is for. */
export interface BoardUser {
  id: string;
  role: 'admin' | 'viewer';
}
export type BoardLevel = 'none' | 'view' | 'edit';

/**
 * The rule for who may do what with a board. Admins: everything. Everyone else signed in sees
 * boards that aren't restricted (and public ones, which show even signed out), and changes
 * only those an admin let them edit.
 */
export function boardLevel(
  user: BoardUser,
  board: { public: boolean; restricted: boolean },
  grant: 'view' | 'edit' | undefined,
): BoardLevel {
  if (user.role === 'admin' || grant === 'edit') return 'edit';
  return !board.restricted || board.public || grant === 'view' ? 'view' : 'none';
}

export interface BoardAccessView {
  restricted: boolean;
  public: boolean;
  /** Everyone who isn't an admin, with what they were given on this board. */
  users: { id: string; username: string; level: 'view' | 'edit' | null }[];
}

// ---- service -----------------------------------------------------------------------------

export class BoardService {
  private readonly ajv = new Ajv2020({
    allErrors: false,
    strict: false,
    code: { regExp: timedRegExp },
  });
  private readonly validators = new Map<string, ValidateFunction>();
  private optionHosts = new Map<string, string[]>();

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    /** Widget types of enabled modules, for options validation. */
    private readonly widgets: () => WidgetType[],
    /** Whether a theme id exists (built-in or saved), for board theme overrides. */
    private readonly themeExists: (id: string) => Promise<boolean> = async () => true,
  ) {}

  async list(): Promise<BoardSummary[]> {
    const rows = await this.db.select().from(boards).orderBy(asc(boards.sortOrder), asc(boards.id));
    return rows.map(summary);
  }

  /** The boards a user may see, each with whether they may change it. */
  async listFor(user: BoardUser): Promise<(BoardSummary & { canEdit: boolean })[]> {
    const [all, grants] = await Promise.all([
      this.list(),
      user.role === 'admin'
        ? []
        : this.db.select().from(boardAccess).where(eq(boardAccess.userId, user.id)),
    ]);
    const byBoard = new Map(grants.map((g) => [g.boardId, g.level]));
    return all.flatMap((b) => {
      const level = boardLevel(user, b, byBoard.get(b.id));
      return level === 'none' ? [] : [{ ...b, canEdit: level === 'edit' }];
    });
  }

  /** What a user may do with a board; 'none' also when it doesn't exist. */
  async levelOf(id: number, user: BoardUser): Promise<BoardLevel> {
    const [r] = await this.db
      .select({ public: boards.public, restricted: boards.restricted, grant: boardAccess.level })
      .from(boards)
      .leftJoin(
        boardAccess,
        and(eq(boardAccess.boardId, boards.id), eq(boardAccess.userId, user.id)),
      )
      .where(eq(boards.id, id));
    return r ? boardLevel(user, r, r.grant ?? undefined) : 'none';
  }

  /** As the user is now (their role may have changed since they connected). */
  async visibleTo(id: number, userId: string): Promise<boolean> {
    const [u] = await this.db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.id, userId));
    return u !== undefined && (await this.levelOf(id, u)) !== 'none';
  }

  /** May this user change at least one board? (The editor's lookups aren't tied to one.) */
  async editsAny(user: BoardUser): Promise<boolean> {
    if (user.role === 'admin') return true;
    const rows = await this.db
      .select({ id: boardAccess.boardId })
      .from(boardAccess)
      .where(and(eq(boardAccess.userId, user.id), eq(boardAccess.level, 'edit')))
      .limit(1);
    return rows.length > 0;
  }

  async access(id: number): Promise<BoardAccessView> {
    const b = await this.require(id);
    const rows = await this.db
      .select({ id: users.id, username: users.username, level: boardAccess.level })
      .from(users)
      .leftJoin(boardAccess, and(eq(boardAccess.userId, users.id), eq(boardAccess.boardId, id)))
      .where(ne(users.role, 'admin'))
      .orderBy(asc(users.username));
    return { restricted: b.restricted, public: b.public, users: rows };
  }

  async setAccess(
    id: number,
    input: z.infer<typeof BoardAccessInput>,
    actor: Actor,
  ): Promise<BoardAccessView> {
    const levels = new Map(input.grants.map((g) => [g.userId, g.level]));
    const row = await this.db.transaction(async (tx) => {
      const [b] = await tx
        .update(boards)
        .set({ restricted: input.restricted })
        .where(eq(boards.id, id))
        .returning();
      if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
      const known = levels.size
        ? await tx
            .select({ id: users.id })
            .from(users)
            .where(inArray(users.id, [...levels.keys()]))
            .for('share')
        : [];
      if (known.length !== levels.size) {
        throw new BoardError('invalid', 'One of these people no longer has an account.');
      }
      await tx.delete(boardAccess).where(eq(boardAccess.boardId, id));
      if (levels.size) {
        await tx
          .insert(boardAccess)
          .values([...levels].map(([userId, level]) => ({ boardId: id, userId, level })));
      }
      return b;
    });
    const view = await this.access(id);
    const named = (level: 'view' | 'edit') =>
      view.users.filter((u) => u.level === level).map((u) => u.username);
    await this.audit(actor, 'board.access', id, {
      restricted: input.restricted,
      view: named('view'),
      edit: named('edit'),
    });
    // Same revision: open boards keep their edits, but everyone following it is checked again.
    await this.publish('board.updated', row);
    return view;
  }

  private async row(idOrSlug: number | string): Promise<BoardRow | undefined> {
    const where =
      typeof idOrSlug === 'number' ? eq(boards.id, idOrSlug) : eq(boards.slug, idOrSlug);
    return this.db
      .select()
      .from(boards)
      .where(where)
      .then((r) => r[0]);
  }

  private async require(id: number): Promise<BoardRow> {
    const b = await this.row(id);
    if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
    return b;
  }

  async defaultBoard(): Promise<BoardRow | undefined> {
    return this.db
      .select()
      .from(boards)
      .where(eq(boards.isDefault, true))
      .then((r) => r[0]);
  }

  /** Shown signed out, as a kiosk (SPEC: Access). */
  async isPublic(id: number): Promise<boolean> {
    const [b] = await this.db
      .select({ public: boards.public })
      .from(boards)
      .where(eq(boards.id, id));
    return b?.public ?? false;
  }

  /** Modules with a widget on a public board: their frontend.js is served signed out. */
  async publicWidgetModules(): Promise<Set<string>> {
    const rows = await this.db
      .selectDistinct({ widget: boardItems.widget })
      .from(boardItems)
      .innerJoin(boards, eq(boards.id, boardItems.boardId))
      .where(eq(boards.public, true));
    return new Set(
      rows.flatMap((r) => (r.widget ? [r.widget.slice(0, r.widget.indexOf('.'))] : [])),
    );
  }

  /** One item, or undefined. */
  async item(boardId: number, itemId: string): Promise<ItemRow | undefined> {
    const [row] = await this.db
      .select()
      .from(boardItems)
      .where(and(eq(boardItems.boardId, boardId), eq(boardItems.id, itemId)));
    return row;
  }

  /** The whole board: metadata, items and each item's effective layout per breakpoint. */
  async get(idOrSlug: number | string): Promise<BoardDoc | undefined> {
    const b = await this.row(idOrSlug);
    if (!b) return undefined;
    const rows = await this.db
      .select()
      .from(boardItems)
      .where(eq(boardItems.boardId, b.id))
      .orderBy(asc(boardItems.position));
    return this.doc(b, rows.map(toItem));
  }

  private doc(b: BoardRow, items: BoardItem[]): BoardDoc {
    const options = b.options as BoardOptions;
    const eff = effectiveLayouts(items, options);
    return {
      ...summary(b),
      options,
      theme: b.theme,
      background: b.background,
      customCss: b.customCss,
      columns: boardColumns(options.columns),
      items: items.map((it) => ({ ...it, effective: eff.get(it.id)! })),
    };
  }

  private async uniqueSlug(base: string, exceptId?: number): Promise<string> {
    const taken = new Set(
      (await this.db.select({ slug: boards.slug, id: boards.id }).from(boards))
        .filter((r) => r.id !== exceptId)
        .map((r) => r.slug),
    );
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
      const s = `${base}-${n}`;
      if (!taken.has(s)) return s;
    }
  }

  async create(input: z.infer<typeof BoardCreate>, actor: Actor): Promise<BoardDoc> {
    if (input.slug && ambiguousSlug(input.slug)) throw new BoardError('invalid', AMBIGUOUS);
    if (input.slug && (await this.row(input.slug))) {
      throw new BoardError('invalid', `The address "${input.slug}" is taken by another board.`);
    }
    const slug = input.slug ?? (await this.uniqueSlug(slugify(input.name)));
    const [{ max } = { max: 0 }] = await this.db
      .select({ max: sql<number>`coalesce(max(${boards.sortOrder}), 0)` })
      .from(boards);
    const [row] = await this.db
      .insert(boards)
      .values({
        slug,
        name: input.name,
        icon: input.icon ?? null,
        sortOrder: Number(max) + 1,
      })
      .returning();
    await this.snapshot(row!, [], actor, 'Created');
    await this.audit(actor, 'board.create', row!.id, { name: row!.name, slug });
    await this.publish('board.created', row!);
    return this.doc(row!, []);
  }

  async update(id: number, patch: BoardPatch, actor: Actor): Promise<BoardDoc> {
    if (patch.theme?.use && !(await this.themeExists(patch.theme.use))) {
      throw new BoardError('invalid', `There's no theme "${patch.theme.use}".`);
    }
    const result = await this.db.transaction(async (tx) => {
      const [b] = await tx.select().from(boards).where(eq(boards.id, id)).for('update');
      if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
      if (patch.revision !== undefined && patch.revision !== b.revision) {
        throw new BoardError(
          'conflict',
          'This board was changed elsewhere. Reload it to see the latest version.',
          { revision: b.revision },
        );
      }
      if (patch.slug && patch.slug !== b.slug) {
        if (ambiguousSlug(patch.slug)) throw new BoardError('invalid', AMBIGUOUS);
        const [other] = await tx.select().from(boards).where(eq(boards.slug, patch.slug));
        if (other) throw new BoardError('invalid', `The address "${patch.slug}" is taken.`);
      }
      const options = patch.options ? { ...(b.options as BoardOptions), ...patch.options } : null;
      if (patch.isDefault) {
        await tx.update(boards).set({ isDefault: false }).where(eq(boards.isDefault, true));
      }
      const [row] = await tx
        .update(boards)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
          ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
          ...(patch.isDefault ? { isDefault: true } : {}),
          ...(patch.public !== undefined ? { public: patch.public } : {}),
          ...(options ? { options } : {}),
          ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
          ...(patch.background !== undefined ? { background: patch.background } : {}),
          ...(patch.customCss !== undefined ? { customCss: patch.customCss } : {}),
          revision: b.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(boards.id, id))
        .returning();
      let items = (
        await tx
          .select()
          .from(boardItems)
          .where(eq(boardItems.boardId, id))
          .orderBy(asc(boardItems.position))
      ).map(toItem);
      // Fewer columns: pull items back inside the grid so the stored layout stays valid.
      if (options && options.columns !== (b.options as BoardOptions).columns) {
        // Tablet and phone layouts are generated again from the clamped desktop layout.
        const eff = effectiveLayouts(items, { ...options, customLayouts: [] });
        items = items.map((it) => ({ ...it, layout: { lg: eff.get(it.id)!.lg } }));
        await this.writeItems(tx, id, items);
        row!.options = { ...options, customLayouts: [] };
        await tx.update(boards).set({ options: row!.options }).where(eq(boards.id, id));
      }
      await this.snapshot(row!, items, actor, 'Settings changed', tx);
      return { row: row!, items };
    });
    const keys = Object.keys(patch).filter((k) => k !== 'revision');
    await this.audit(actor, 'board.update', id, { keys });
    await this.publish('board.updated', result.row);
    return this.doc(result.row, result.items);
  }

  async delete(id: number, actor: Actor): Promise<void> {
    await this.db.transaction(async (tx) => {
      const all = await tx
        .select()
        .from(boards)
        .orderBy(asc(boards.sortOrder), asc(boards.id))
        .for('update');
      const b = all.find((x) => x.id === id);
      if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
      if (all.length === 1) {
        throw new BoardError(
          'last_board',
          'This is the only board. Add another before removing it.',
        );
      }
      await tx.delete(boards).where(eq(boards.id, id));
      if (b.isDefault) {
        const next = all.find((x) => x.id !== id)!;
        await tx.update(boards).set({ isDefault: true }).where(eq(boards.id, next.id));
      }
      await this.audit(actor, 'board.delete', id, { name: b.name }, tx);
    });
    await this.refreshWidgetHosts();
    this.bus.publish({
      type: 'board.deleted',
      source: 'core',
      subject: `board:${id}`,
      payload: { id },
    });
  }

  async reorder(ids: number[], actor: Actor): Promise<BoardSummary[]> {
    const existing = await this.list();
    const known = new Set(existing.map((b) => b.id));
    if (
      ids.length !== known.size ||
      !ids.every((i) => known.has(i)) ||
      new Set(ids).size !== ids.length
    ) {
      throw new BoardError('invalid', 'Give every board exactly once.');
    }
    await this.db.transaction(async (tx) => {
      for (const [i, bid] of ids.entries()) {
        await tx
          .update(boards)
          .set({ sortOrder: i + 1 })
          .where(eq(boards.id, bid));
      }
    });
    await this.audit(actor, 'board.reorder', null, { ids });
    return this.list();
  }

  /** Validate a full items list for a board; returns them normalized. */
  validateItems(input: unknown[], options: BoardOptions): BoardItem[] {
    const items: BoardItem[] = [];
    const problems: { itemId: string; message: string }[] = [];
    if (input.length > MAX_ITEMS) {
      throw new BoardError('invalid', `A board holds at most ${MAX_ITEMS} items.`);
    }
    for (const [i, raw] of input.entries()) {
      const r = ItemInput.safeParse(raw);
      if (!r.success) {
        const issue = r.error.issues[0]!;
        const id = (raw as { id?: unknown })?.id;
        problems.push({
          itemId: typeof id === 'string' ? id : `#${i}`,
          message: `${issue.path.join('.') || 'item'}: ${issue.message}`,
        });
        continue;
      }
      items.push(r.data);
    }
    if (!problems.length) problems.push(...checkLayout(items, options));
    if (!problems.length) {
      const types = new Map(this.widgets().map((w) => [w.key, w]));
      for (const it of items) {
        if (it.kind !== 'widget') continue;
        const t = types.get(it.widget!);
        // A widget whose module is off or gone keeps its options; it renders as unavailable.
        if (!t?.optionsSchema) continue;
        const v = this.validator(t.key, t.optionsSchema);
        if (!v(it.options)) {
          const e = v.errors?.[0];
          problems.push({
            itemId: it.id,
            message: `Options for ${t.name}: ${e?.instancePath || '/'} ${e?.message ?? 'invalid'}`,
          });
        }
      }
    }
    if (problems.length) {
      throw new BoardError('invalid', problems[0]!.message, { problems });
    }
    return items;
  }

  private validator(key: string, schema: object): ValidateFunction {
    const cacheKey = `${key}:${JSON.stringify(schema)}`;
    let v = this.validators.get(cacheKey);
    if (!v) {
      v = this.ajv.compile(schema);
      this.validators.set(cacheKey, v);
    }
    return v;
  }

  /** Replace a board's items (the editor's save). Refused if `revision` is stale. */
  async saveContent(
    id: number,
    input: {
      revision: number;
      items: unknown[];
      summary?: string;
      customLayouts?: ('md' | 'sm')[];
    },
    actor: Actor,
  ): Promise<BoardDoc> {
    const result = await this.db.transaction(async (tx) => {
      const [b] = await tx.select().from(boards).where(eq(boards.id, id)).for('update');
      if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
      if (input.revision !== b.revision) {
        throw new BoardError(
          'conflict',
          'This board was changed elsewhere. Reload it to see the latest version.',
          { revision: b.revision },
        );
      }
      const options: BoardOptions = {
        ...(b.options as BoardOptions),
        ...(input.customLayouts ? { customLayouts: input.customLayouts } : {}),
      };
      const items = this.validateItems(input.items, options);
      await this.checkBindings(tx, items);
      await this.writeItems(tx, id, items);
      const [row] = await tx
        .update(boards)
        .set({ revision: b.revision + 1, options, updatedAt: new Date() })
        .where(eq(boards.id, id))
        .returning();
      await this.snapshot(row!, items, actor, input.summary ?? 'Edited', tx);
      return { row: row!, items };
    });
    await this.publish('board.updated', result.row);
    return this.doc(result.row, result.items);
  }

  /** Bound integrations must exist and be of a type the widget accepts. */
  private async checkBindings(tx: Tx, items: BoardItem[]) {
    const bound = items.filter((it) => it.integrationId != null);
    if (!bound.length) return;
    const rows = await tx
      .select({ id: integrations.id, type: integrations.type })
      .from(integrations)
      .where(inArray(integrations.id, [...new Set(bound.map((it) => it.integrationId!))]));
    const typeOf = new Map(rows.map((r) => [r.id, r.type]));
    const widgets = new Map(this.widgets().map((w) => [w.key, w]));
    for (const it of bound) {
      if (it.kind !== 'widget') {
        throw new BoardError('invalid', 'Only widgets can be bound to an integration.');
      }
      const type = typeOf.get(it.integrationId!);
      if (!type) throw new BoardError('invalid', `There's no integration ${it.integrationId}.`);
      const w = widgets.get(it.widget!);
      // A widget whose module is off keeps its binding; it renders as unavailable.
      const accepts = w ? bindingTypes(w) : [];
      if (w && !accepts.includes('*') && !accepts.includes(type)) {
        throw new BoardError('invalid', `${w.name} can't use a ${type} integration.`, {
          problems: [{ itemId: it.id, message: `Wrong integration type ${type}.` }],
        });
      }
    }
  }

  private async writeItems(tx: Tx, boardId: number, items: BoardItem[]) {
    await tx.delete(boardItems).where(eq(boardItems.boardId, boardId));
    if (!items.length) return;
    // Restored revisions and copies may point at integrations deleted since: unbind those.
    const wanted = [
      ...new Set(items.flatMap((it) => (it.integrationId ? [it.integrationId] : []))),
    ];
    const existing = wanted.length
      ? new Set(
          (
            await tx
              .select({ id: integrations.id })
              .from(integrations)
              .where(inArray(integrations.id, wanted))
          ).map((r) => r.id),
        )
      : new Set<number>();
    await tx.insert(boardItems).values(
      items.map((it, position) => ({
        id: it.id,
        boardId,
        parentId: it.parentId,
        kind: it.kind,
        widget: it.kind === 'widget' ? it.widget! : null,
        title: it.title ?? null,
        options: it.options,
        appearance: it.appearance,
        layout: it.layout,
        collapsed: it.collapsed,
        integrationId:
          it.kind === 'widget' && it.integrationId && existing.has(it.integrationId)
            ? it.integrationId
            : null,
        position,
      })),
    );
  }

  private async snapshot(
    b: BoardRow,
    items: BoardItem[],
    actor: Actor,
    summaryText: string,
    tx: Tx | Db = this.db,
  ) {
    const snap = {
      name: b.name,
      slug: b.slug,
      icon: b.icon,
      public: b.public,
      options: b.options,
      theme: b.theme,
      background: b.background,
      customCss: b.customCss,
      items,
    };
    await tx.insert(boardRevisions).values({
      boardId: b.id,
      revision: b.revision,
      snapshot: snap,
      actorId: actor.actorId ?? null,
      summary: summaryText.slice(0, 200),
    });
    await tx
      .delete(boardRevisions)
      .where(
        and(
          eq(boardRevisions.boardId, b.id),
          lt(boardRevisions.revision, b.revision - REVISIONS_KEPT + 1),
        ),
      );
  }

  async revisions(id: number) {
    await this.require(id);
    return this.db
      .select({
        revision: boardRevisions.revision,
        summary: boardRevisions.summary,
        actorId: boardRevisions.actorId,
        createdAt: boardRevisions.createdAt,
        itemCount: sql<number>`jsonb_array_length(${boardRevisions.snapshot}->'items')`,
        /** Which tablet/phone layouts the version had of its own (desktop always). */
        customLayouts: sql<
          ('md' | 'sm')[]
        >`coalesce(${boardRevisions.snapshot}->'options'->'customLayouts', '[]'::jsonb)`,
      })
      .from(boardRevisions)
      .where(eq(boardRevisions.boardId, id))
      .orderBy(desc(boardRevisions.revision));
  }

  /** Make an earlier revision current again (as a new revision). Keeps name and address. */
  async restore(id: number, revision: number, actor: Actor): Promise<BoardDoc> {
    const [snap] = await this.db
      .select()
      .from(boardRevisions)
      .where(and(eq(boardRevisions.boardId, id), eq(boardRevisions.revision, revision)));
    if (!snap) throw new BoardError('not_found', `Board ${id} has no revision ${revision}.`);
    const s = snap.snapshot as {
      options: BoardOptions;
      theme: Record<string, unknown> | null;
      background: Record<string, unknown> | null;
      customCss: string;
      icon: string | null;
      items: BoardItem[];
    };
    const result = await this.db.transaction(async (tx) => {
      const [b] = await tx.select().from(boards).where(eq(boards.id, id)).for('update');
      if (!b) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
      await this.writeItems(tx, id, s.items);
      const [row] = await tx
        .update(boards)
        .set({
          options: s.options,
          // Snapshots from before 3.5 (or of a theme since deleted) may not validate: drop those.
          theme: BoardTheme.nullable().safeParse(s.theme).data ?? null,
          background: Background.nullable().safeParse(s.background).data ?? null,
          customCss: s.customCss,
          icon: s.icon,
          revision: b.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(boards.id, id))
        .returning();
      await this.snapshot(row!, s.items, actor, `Restored revision ${revision}`, tx);
      return { row: row!, items: s.items };
    });
    await this.audit(actor, 'board.restore', id, { revision });
    await this.publish('board.updated', result.row);
    return this.doc(result.row, result.items);
  }

  /**
   * Copy items (sections with everything in them) to the bottom of another board's top-level
   * grid, with new ids. Works without loading both boards in the editor.
   */
  async copyItems(
    fromId: number,
    itemIds: string[],
    toId: number,
    actor: Actor,
  ): Promise<{ board: BoardDoc; copied: string[] }> {
    const source = await this.get(fromId);
    if (!source) throw new BoardError('not_found', `Board ${fromId} doesn't exist.`);
    const target = await this.get(toId);
    if (!target) throw new BoardError('not_found', `Board ${toId} doesn't exist.`);
    const wanted = new Set(itemIds);
    const missing = itemIds.filter((i) => !source.items.some((it) => it.id === i));
    if (missing.length)
      throw new BoardError('invalid', `Not on board ${fromId}: ${missing.join(', ')}.`);
    // Selected items plus everything inside selected sections; drop items whose ancestor is selected.
    const children = new Map<string, string[]>();
    for (const it of source.items) {
      if (it.parentId) children.set(it.parentId, [...(children.get(it.parentId) ?? []), it.id]);
    }
    const take = new Set<string>();
    const add = (i: string) => {
      take.add(i);
      for (const c of children.get(i) ?? []) add(c);
    };
    for (const i of wanted) add(i);
    const ids = new Map<string, string>();
    for (const i of take) ids.set(i, randomUUID());
    const cols = target.columns.lg;
    const strip = ({ effective: _e, ...it }: BoardDoc['items'][number]): BoardItem => it;
    const targetItems = target.items.map(strip);
    let y = nextPosition(targetItems, null, 1, 1).y;
    const copies: BoardItem[] = [];
    for (const it of source.items) {
      if (!take.has(it.id)) continue;
      const topLevel = !it.parentId || !take.has(it.parentId);
      const base = strip(it);
      const copy: BoardItem = {
        ...base,
        id: ids.get(it.id)!,
        parentId: topLevel ? null : ids.get(it.parentId!)!,
        layout: { lg: { ...base.layout.lg } },
      };
      if (topLevel) {
        const w = Math.min(copy.layout.lg.w, cols);
        copy.layout.lg = { x: 0, y, w, h: copy.layout.lg.h };
        y += copy.layout.lg.h;
      }
      copies.push(copy);
    }
    const board = await this.saveContent(
      toId,
      {
        revision: target.revision,
        items: [...targetItems, ...copies],
        summary: `Copied ${copies.length} item(s) from ${source.name}`,
      },
      actor,
    );
    await this.audit(actor, 'board.copy_items', toId, { from: fromId, count: copies.length });
    return { board, copied: copies.map((c) => c.id) };
  }

  /**
   * A new board with the same settings and content, made in one transaction: a copy is whole
   * or doesn't exist.
   */
  async duplicate(id: number, actor: Actor): Promise<BoardDoc> {
    const src = await this.get(id);
    if (!src) throw new BoardError('not_found', `Board ${id} doesn't exist.`);
    const name = `${src.name} (copy)`.slice(0, 60);
    const slug = await this.uniqueSlug(slugify(name));
    // What's stored on the source is copied as it is, like a restored revision.
    const items: BoardItem[] = src.items.map(({ effective: _e, ...it }) => it);
    const row = await this.db.transaction(async (tx) => {
      const [{ max } = { max: 0 }] = await tx
        .select({ max: sql<number>`coalesce(max(${boards.sortOrder}), 0)` })
        .from(boards);
      const [created] = await tx
        .insert(boards)
        .values({
          slug,
          name,
          icon: src.icon,
          sortOrder: Number(max) + 1,
          options: src.options,
          theme: src.theme,
          background: src.background,
          customCss: src.customCss,
          restricted: src.restricted,
        })
        .returning();
      // A copy shows the same things, so the same people see it.
      const grants = await tx.select().from(boardAccess).where(eq(boardAccess.boardId, id));
      if (grants.length) {
        await tx.insert(boardAccess).values(grants.map((g) => ({ ...g, boardId: created!.id })));
      }
      await this.writeItems(tx, created!.id, items);
      await this.snapshot(created!, items, actor, `Duplicated from ${src.name}`, tx);
      return created!;
    });
    await this.audit(actor, 'board.create', row.id, { name, slug, from: id });
    await this.publish('board.created', row);
    return this.doc(row, items);
  }

  /** Hosts of URLs in each module's widget options (permissions.network `"widgets"`). */
  widgetHostsFor(moduleId: string): string[] {
    return this.optionHosts.get(moduleId) ?? [];
  }

  async refreshWidgetHosts(): Promise<void> {
    const rows = await this.db
      .select({ widget: boardItems.widget, options: boardItems.options })
      .from(boardItems)
      .where(eq(boardItems.kind, 'widget'));
    const next = new Map<string, string[]>();
    for (const r of rows) {
      if (!r.widget) continue;
      const id = r.widget.slice(0, r.widget.indexOf('.'));
      const hosts = integrationHosts((r.options ?? {}) as Record<string, unknown>);
      if (hosts.length) next.set(id, [...new Set([...(next.get(id) ?? []), ...hosts])]);
    }
    this.optionHosts = next;
  }

  // Refresh hosts first, so a provider run triggered by the event may reach a new URL.
  private async publish(type: 'board.created' | 'board.updated', b: BoardRow) {
    await this.refreshWidgetHosts();
    this.bus.publish({
      type,
      source: 'core',
      subject: `board:${b.id}`,
      payload: { id: b.id, slug: b.slug, revision: b.revision },
    });
  }

  private audit(
    actor: Actor,
    action: string,
    id: number | null,
    details: Record<string, unknown>,
    db: Tx | Db = this.db,
  ) {
    return recordActivity(db as Db, {
      ...actor,
      action,
      subject: id === null ? null : `board:${id}`,
      result: 'ok',
      details,
    });
  }
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The integration types a widget accepts, as full keys: manifest entries are a type id of the
 * widget's own module (`"endpoint"`) or a full `"<module>.<type>"`.
 */
export function bindingTypes(w: { moduleId: string; integrationTypes?: string[] }): string[] {
  // "*": any integration (e.g. an app tile showing the health of what it links to).
  return (w.integrationTypes ?? []).map((t) =>
    t === '*' || t.includes('.') ? t : `${w.moduleId}.${t}`,
  );
}
