import { randomBytes } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { boards, settings } from '../db/schema/index.js';
import type { ActorRef } from '../modules/manager.js';
import type { EventBus } from './events.js';

/**
 * Themes and global appearance (SPEC: Customization). A theme is a small set of values that
 * the web turns into `--colony-*` tokens, so the shell and every module widget re-theme
 * together. Resolution: global theme (by mode) → board theme override → item accent →
 * custom CSS (global, then board). See docs/THEMING.md.
 */

const Hex = z
  .string()
  .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, 'Use a hex color like #4f8cff.')
  .transform((s) => s.toLowerCase());

/** Font stacks are local only (nothing is fetched); the web maps each to a stack. */
export const FONTS = ['system', 'humanist', 'geometric', 'rounded', 'serif', 'mono'] as const;

/** Everything optional except `base`: unset values come from the base (dark or light). */
export const ThemeTokens = z
  .object({
    base: z.enum(['dark', 'light']),
    accent: Hex.nullable(),
    /** Page background. */
    background: Hex.nullable(),
    /** Card (surface) color. */
    card: Hex.nullable(),
    /** Card background opacity, so board backgrounds can show through. */
    cardOpacity: z.number().min(0.2).max(1),
    /** Corner radius in px. */
    radius: z.number().min(0).max(24),
    /** Space scale multiplier: 0.75 compact … 1.25 roomy. */
    density: z.number().min(0.75).max(1.25),
    /** Gap between board items in px. */
    gap: z.number().int().min(0).max(32),
    font: z.enum(FONTS),
  })
  .partial()
  .required({ base: true })
  .strict();
export type ThemeTokens = z.infer<typeof ThemeTokens>;

/** A board's override: another theme, and/or individual values on top. */
export const BoardTheme = z
  .object({
    use: z.string().max(40).nullable(),
    tokens: ThemeTokens.partial().strict(),
  })
  .partial()
  .strict();
export type BoardTheme = z.infer<typeof BoardTheme>;

/** Image backgrounds: an upload (`/uploads/<sha256>.<ext>`) or an http(s) URL. */
const ImageRef = z
  .string()
  .max(2000)
  .refine(
    (s) => /^\/uploads\/[0-9a-f]{64}\.(png|jpe?g|webp|gif)$/.test(s) || /^https?:\/\/\S+$/i.test(s),
    'Use an uploaded image or an http(s) URL.',
  );

export const Background = z
  .object({
    kind: z.enum(['none', 'color', 'gradient', 'image']),
    color: Hex.nullable(),
    from: Hex.nullable(),
    to: Hex.nullable(),
    angle: z.number().int().min(0).max(360),
    image: ImageRef.nullable(),
    blur: z.number().min(0).max(40),
    /** 0 = as is … 0.9 = nearly black. */
    dim: z.number().min(0).max(0.9),
    fit: z.enum(['cover', 'contain', 'tile', 'center']),
  })
  .partial()
  .required({ kind: true })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === 'image' && !b.image)
      ctx.addIssue({ code: 'custom', path: ['image'], message: 'Choose an image.' });
    if (b.kind === 'color' && !b.color)
      ctx.addIssue({ code: 'custom', path: ['color'], message: 'Choose a color.' });
  });
export type Background = z.infer<typeof Background>;

export const ThemeInput = z.object({
  name: z.string().trim().min(1).max(60),
  tokens: ThemeTokens,
});

export const ThemePatch = ThemeInput.partial().strict();

export const AppearanceInput = z
  .object({
    /** auto follows the device's preference. Each browser can still flip it (top bar). */
    mode: z.enum(['dark', 'light', 'auto']),
    dark: z.string().max(40),
    light: z.string().max(40),
    customCss: z.string().max(65_536),
  })
  .partial()
  .strict();

export interface Theme {
  id: string;
  name: string;
  builtIn: boolean;
  tokens: ThemeTokens;
}

export interface Appearance {
  mode: 'dark' | 'light' | 'auto';
  dark: string;
  light: string;
  customCss: string;
  themes: Theme[];
}

export const BUILT_IN_THEMES: Theme[] = [
  { id: 'colony-dark', name: 'Colony Dark', builtIn: true, tokens: { base: 'dark' } },
  { id: 'colony-light', name: 'Colony Light', builtIn: true, tokens: { base: 'light' } },
];

export const APPEARANCE_LIMITS = { themes: 50 };

const DEFAULTS = {
  mode: 'dark',
  dark: 'colony-dark',
  light: 'colony-light',
  customCss: '',
} as const;

type Stored = Omit<Appearance, 'themes'>;

const StoredThemes = z.array(
  z.object({ id: z.string(), name: z.string(), tokens: ThemeTokens }).strict(),
);

export class AppearanceError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'in_use' | 'built_in',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Stored as two rows of core.settings (`appearance`, `themes`) next to the general
 * settings, which ignore keys they don't know.
 */
export class AppearanceService {
  private cache: Appearance | null = null;

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
  ) {}

  async get(): Promise<Appearance> {
    if (this.cache) return this.cache;
    const rows = await this.db
      .select()
      .from(settings)
      .where(inArray(settings.key, ['appearance', 'themes']));
    const raw = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const stored = AppearanceInput.safeParse(raw.appearance ?? {});
    const saved = StoredThemes.safeParse(raw.themes ?? []);
    const themes = [
      ...BUILT_IN_THEMES,
      ...(saved.success ? saved.data.map((t) => ({ ...t, builtIn: false })) : []),
    ];
    const a: Appearance = { ...DEFAULTS, ...(stored.success ? stored.data : {}), themes };
    // A theme that went missing (restored backup, hand edit) falls back to the built-in.
    if (!themes.some((t) => t.id === a.dark)) a.dark = DEFAULTS.dark;
    if (!themes.some((t) => t.id === a.light)) a.light = DEFAULTS.light;
    return (this.cache = a);
  }

  async themeExists(id: string): Promise<boolean> {
    return (await this.get()).themes.some((t) => t.id === id);
  }

  async update(input: z.infer<typeof AppearanceInput>, actor: ActorRef): Promise<Appearance> {
    const cur = await this.get();
    for (const k of ['dark', 'light'] as const) {
      const id = input[k];
      if (id !== undefined && !cur.themes.some((t) => t.id === id))
        throw new AppearanceError('invalid', `There's no theme "${id}".`);
    }
    const next: Stored = {
      mode: input.mode ?? cur.mode,
      dark: input.dark ?? cur.dark,
      light: input.light ?? cur.light,
      customCss: input.customCss ?? cur.customCss,
    };
    await this.write('appearance', next);
    await this.audit(actor, 'appearance.update', { changed: Object.keys(input) });
    return this.changed();
  }

  async createTheme(input: z.infer<typeof ThemeInput>, actor: ActorRef): Promise<Theme> {
    const saved = await this.saved();
    if (saved.length >= APPEARANCE_LIMITS.themes)
      throw new AppearanceError(
        'invalid',
        `You can save up to ${APPEARANCE_LIMITS.themes} themes.`,
      );
    const theme = { id: `t-${randomBytes(6).toString('hex')}`, ...input };
    await this.write('themes', [...saved, theme]);
    await this.audit(actor, 'theme.create', { id: theme.id, name: theme.name });
    await this.changed();
    return { ...theme, builtIn: false };
  }

  async updateTheme(
    id: string,
    patch: z.infer<typeof ThemePatch>,
    actor: ActorRef,
  ): Promise<Theme> {
    if (BUILT_IN_THEMES.some((t) => t.id === id))
      throw new AppearanceError('built_in', 'Built-in themes can’t be changed. Duplicate one.');
    const saved = await this.saved();
    const i = saved.findIndex((t) => t.id === id);
    if (i < 0) throw new AppearanceError('not_found', `There's no theme "${id}".`);
    const theme = { ...saved[i]!, ...patch };
    saved[i] = theme;
    await this.write('themes', saved);
    await this.audit(actor, 'theme.update', { id, changed: Object.keys(patch) });
    await this.changed();
    return { ...theme, builtIn: false };
  }

  async deleteTheme(id: string, actor: ActorRef): Promise<void> {
    if (BUILT_IN_THEMES.some((t) => t.id === id))
      throw new AppearanceError('built_in', 'Built-in themes can’t be deleted.');
    const saved = await this.saved();
    const theme = saved.find((t) => t.id === id);
    if (!theme) throw new AppearanceError('not_found', `There's no theme "${id}".`);
    const cur = await this.get();
    const usedBy = (await this.db.select({ name: boards.name, theme: boards.theme }).from(boards))
      .filter((b) => (b.theme as BoardTheme | null)?.use === id)
      .map((b) => b.name);
    const global = cur.dark === id || cur.light === id;
    if (global || usedBy.length) {
      throw new AppearanceError(
        'in_use',
        global
          ? `"${theme.name}" is the ${cur.dark === id ? 'dark' : 'light'} theme. Choose another one first.`
          : `"${theme.name}" is used by ${usedBy.join(', ')}.`,
        { global, boards: usedBy },
      );
    }
    await this.write(
      'themes',
      saved.filter((t) => t.id !== id),
    );
    await this.audit(actor, 'theme.delete', { id, name: theme.name });
    await this.changed();
  }

  private async saved() {
    return (await this.get()).themes
      .filter((t) => !t.builtIn)
      .map(({ id, name, tokens }) => ({ id, name, tokens }));
  }

  private async write(key: 'appearance' | 'themes', value: unknown) {
    await this.db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }

  /** Drop the cache and tell open pages (live topic `appearance`). */
  private async changed(): Promise<Appearance> {
    this.cache = null;
    const a = await this.get();
    this.bus.publish({ type: 'appearance.updated', source: 'core', subject: 'core', payload: {} });
    return a;
  }

  private audit(actor: ActorRef, action: string, details: Record<string, unknown>) {
    return recordActivity(this.db, { ...actor, action, subject: 'core', result: 'ok', details });
  }
}
