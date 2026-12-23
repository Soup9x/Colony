import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { settings } from '../db/schema/index.js';
import { isAddressOrRange } from '../server/trustProxy.js';

/** A search shortcut: `!<key> words` opens `url` with `%s` replaced by the words. */
export const Bang = z
  .object({
    key: z.string().regex(/^[a-z0-9]{1,10}$/, 'Use 1–10 lowercase letters or digits.'),
    name: z.string().trim().min(1).max(40),
    url: z
      .string()
      .max(500)
      .regex(/^https?:\/\/\S+$/i, 'Use an http(s) URL.')
      .refine((u) => u.includes('%s'), 'Put %s where the search words go.'),
  })
  .strict();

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
  /** Ctrl/Cmd+K `!bang` shortcuts. */
  bangs: z
    .array(Bang)
    .max(50)
    .refine(
      (l) => new Set(l.map((b) => b.key)).size === l.length,
      'Each shortcut needs its own key.',
    ),
});

export const SecuritySettings = z.object({
  /** Admin toggle: every account must enroll in 2FA. Off by default (SPEC). */
  require2fa: z.boolean(),
  /** Minutes without anyone using the page before a session ends (5 minutes to 30 days). */
  sessionIdleMinutes: z
    .number()
    .int()
    .min(5)
    .max(30 * 24 * 60),
  /** Hours after signing in that a session ends however much it's used; 0 = no limit. */
  sessionMaxHours: z
    .number()
    .int()
    .min(0)
    .max(365 * 24),
  /** Proxies whose forwarded headers count, next to COLONY_TRUST_PROXY (IPs or CIDRs). */
  trustedProxies: z
    .array(
      z.string().trim().refine(isAddressOrRange, 'Use an IP address or a range like 10.0.0.0/8.'),
    )
    .max(20),
});

export const NotificationSettings = z.object({
  /** Colony's own address, for links in notifications; null = the one it was installed with. */
  linkAddress: z
    .url({ protocol: /^https?$/ })
    .max(300)
    .transform((u) => new URL(u).origin)
    .nullable(),
});

export const AgentSettings = z.object({
  /** Offer newer bundled agent builds to agents as they connect. */
  agentAutoUpdate: z.boolean(),
});

export const UpdateSettings = z.object({
  /** Hours between update checks with GitHub; 0 = only when the admin clicks "Check now". */
  updateCheckHours: z
    .number()
    .int()
    .min(0)
    .max(24 * 30),
});

/** Scheduled backups and the self-heartbeat (Admin → Backups, Admin → System). */
export const SystemSettings = z.object({
  backupSchedule: z.enum(['off', 'daily', 'weekly']),
  /** Hour of day (Colony's time zone) the scheduled backup runs; weekly = Sundays. */
  backupHour: z.number().int().min(0).max(23),
  /** Scheduled backups kept (here and in the copy folder). */
  backupKeep: z.number().int().min(1).max(90),
  /** Also copy each backup into this folder (a mounted share under /backups, /mnt or /media). */
  backupCopyDir: z.string().max(200).nullable(),
  /** Seconds between self-heartbeat pings (the URL itself is a sealed secret). */
  heartbeatIntervalSec: z.number().int().min(30).max(3600),
});

/** Internal flags set by the first-run wizard. */
export const WizardSettings = z.object({
  wizardComplete: z.boolean(),
  starterBoard: z.enum(['empty', 'sample']).nullable(),
  /** Bundled modules already installed once on boot: never installed again (an admin may remove them). */
  bundledInstalled: z.array(z.string().max(64)).max(100),
});

export const AllSettings = z.object({
  ...GeneralSettings.shape,
  ...SecuritySettings.shape,
  ...NotificationSettings.shape,
  ...AgentSettings.shape,
  ...UpdateSettings.shape,
  ...SystemSettings.shape,
  ...WizardSettings.shape,
});
export type AllSettings = z.infer<typeof AllSettings>;

export const DEFAULT_SETTINGS: AllSettings = {
  timezone: 'UTC',
  timeFormat: '24h',
  dateFormat: 'YYYY-MM-DD',
  temperatureUnit: 'C',
  dataUnit: 'iec',
  bangs: [
    { key: 'g', name: 'Google', url: 'https://www.google.com/search?q=%s' },
    { key: 'ddg', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
    { key: 'w', name: 'Wikipedia', url: 'https://en.wikipedia.org/w/index.php?search=%s' },
    { key: 'gh', name: 'GitHub', url: 'https://github.com/search?q=%s' },
    { key: 'yt', name: 'YouTube', url: 'https://www.youtube.com/results?search_query=%s' },
  ],
  require2fa: false,
  sessionIdleMinutes: 30 * 24 * 60,
  sessionMaxHours: 30 * 24,
  trustedProxies: [],
  linkAddress: null,
  agentAutoUpdate: true,
  updateCheckHours: 6,
  backupSchedule: 'daily',
  backupHour: 3,
  backupKeep: 7,
  backupCopyDir: null,
  heartbeatIntervalSec: 60,
  wizardComplete: false,
  starterBoard: null,
  bundledInstalled: [],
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

  /** Without waiting: `req.ip` needs it. Empty until the first read (main.ts reads the settings before it is ready). */
  get trustedProxies(): readonly string[] {
    return this.#cache?.trustedProxies ?? DEFAULT_SETTINGS.trustedProxies;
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
  // Fall back to the default for each stored value that no longer validates: only those,
  // or one bad value would also turn off require2fa and bring the setup wizard back.
  const parsed = AllSettings.safeParse(merged);
  if (parsed.success) return parsed.data;
  const defaults: Record<string, unknown> = DEFAULT_SETTINGS;
  for (const issue of parsed.error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && key in defaults) merged[key] = defaults[key];
  }
  const again = AllSettings.safeParse(merged);
  return again.success ? again.data : DEFAULT_SETTINGS;
}

/** Upsert a validated partial. Returns the full settings afterwards. */
export async function updateSettings(db: Db, patch: Partial<AllSettings>): Promise<AllSettings> {
  const entries = Object.entries(patch).filter(([k]) => k in DEFAULT_SETTINGS);
  for (const [key, value] of entries) {
    if (value === null && DEFAULT_SETTINGS[key as keyof AllSettings] === null) {
      // The column can't hold SQL NULL; the default is null anyway.
      await db.delete(settings).where(eq(settings.key, key));
      continue;
    }
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }
  return getSettings(db);
}
