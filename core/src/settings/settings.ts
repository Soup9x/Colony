import { z } from 'zod';
import type { Db } from '../db/client.js';
import { settings } from '../db/schema/index.js';

/**
 * Global settings (SPEC: Shared standards → Global settings). Every key has a default, so
 * reading never fails; only changed keys are stored. SDK formatting helpers read these.
 */
export const GeneralSettings = z.object({
  /** IANA time zone, e.g. "Europe/Berlin". */
  timezone: z.string().refine(isTimeZone, 'Unknown time zone'),
  timeFormat: z.enum(['24h', '12h']),
  dateFormat: z.enum(['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY']),
  temperatureUnit: z.enum(['C', 'F']),
  /** iec = KiB/MiB (1024), si = kB/MB (1000). */
  dataUnit: z.enum(['iec', 'si']),
});

export const SecuritySettings = z.object({
  /** Admin toggle: every account must enroll in 2FA. Off by default (SPEC). */
  require2fa: z.boolean(),
});

/** Internal flags set by the first-run wizard. */
export const WizardSettings = z.object({
  wizardComplete: z.boolean(),
  starterBoard: z.enum(['empty', 'sample']).nullable(),
});

export const AllSettings = z.object({
  ...GeneralSettings.shape,
  ...SecuritySettings.shape,
  ...WizardSettings.shape,
});
export type AllSettings = z.infer<typeof AllSettings>;

export const DEFAULT_SETTINGS: AllSettings = {
  timezone: 'UTC',
  timeFormat: '24h',
  dateFormat: 'YYYY-MM-DD',
  temperatureUnit: 'C',
  dataUnit: 'iec',
  require2fa: false,
  wizardComplete: false,
  starterBoard: null,
};

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Cached settings for the single core process. Reads are hot (every request checks
 * require2fa), writes are rare and go through `update`, which refreshes the cache.
 */
export class SettingsStore {
  #cache: AllSettings | null = null;
  readonly #listeners: ((s: AllSettings) => void)[] = [];
  constructor(private readonly db: Db) {}

  /** Called after every update (e.g. to push new formatting prefs to module workers). */
  onChange(fn: (s: AllSettings) => void): void {
    this.#listeners.push(fn);
  }

  async get(): Promise<AllSettings> {
    return (this.#cache ??= await getSettings(this.db));
  }

  async update(patch: Partial<AllSettings>): Promise<AllSettings> {
    this.#cache = await updateSettings(this.db, patch);
    for (const fn of this.#listeners) {
      try {
        fn(this.#cache);
      } catch {
        /* a listener must not break saving settings */
      }
    }
    return this.#cache;
  }
}

export async function getSettings(db: Db): Promise<AllSettings> {
  const rows = await db.select().from(settings);
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) merged[r.key] = r.value;
  // Fall back to defaults for anything stored that no longer validates.
  const parsed = AllSettings.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/** Upsert a validated partial. Returns the full settings afterwards. */
export async function updateSettings(db: Db, patch: Partial<AllSettings>): Promise<AllSettings> {
  const entries = Object.entries(patch).filter(([k]) => k in DEFAULT_SETTINGS);
  for (const [key, value] of entries) {
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }
  return getSettings(db);
}
