import { Cron } from 'croner';
import { z } from 'zod';

/**
 * Whether and when a host's internet speed test runs. It is off until an admin turns it on
 * here or on the host, and the host can refuse it (`colony-agent settings --speedtest off`).
 *
 * The agent runs a collector as soon as its config lists it. So the core lists `speedtest`
 * only while a run is due and takes it out again once the result is in: the times hold on
 * every agent version, and a reconnect or a restart doesn't start an extra run.
 */

const HOUR = 3_600_000;
/** A set time that was missed (the host was off) is caught up for this long, then skipped. */
const CATCH_UP_MS = HOUR;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** Every run moves up to 350 MB (and the agent repeats a run under 30 minutes old). */
function anHourApart(times: string[]): boolean {
  const m = times.map(minutes).sort((a, b) => a - b);
  return m.length < 2 || m.every((v, i) => (i ? v - m[i - 1]! : v + 1440 - m.at(-1)!) >= 60);
}

export const SpeedtestInput = z
  .object({
    enabled: z.boolean(),
    mode: z.enum(['interval', 'times']),
    everyHours: z.number().int().min(1).max(168),
    /** `HH:MM` in Colony's time zone, every day. */
    times: z.array(z.string().regex(TIME, 'Use HH:MM')).max(24),
  })
  .refine((s) => s.mode !== 'times' || s.times.length > 0, 'Add at least one time.')
  .refine((s) => anHourApart(s.times), 'Times must be at least an hour apart.')
  .transform((s) => ({ ...s, times: [...s.times].sort() }));

export interface SpeedtestSchedule extends z.infer<typeof SpeedtestInput> {
  /** When it was saved: a set time before that isn't caught up. */
  since?: string;
}

export const DEFAULT_SPEEDTEST: SpeedtestSchedule = {
  enabled: true,
  mode: 'interval',
  everyHours: 3,
  times: [],
};

/** When the next run is due (ms); not after `now` means now. Null: paused. */
export function nextRun(
  s: SpeedtestSchedule,
  lastAt: number | null,
  now: number,
  timezone: string,
): number | null {
  if (!s.enabled) return null;
  if (s.mode === 'interval') return lastAt === null ? now : lastAt + s.everyHours * HOUR;
  const from = new Date(
    Math.max(now - CATCH_UP_MS, lastAt ?? 0, s.since ? Date.parse(s.since) : 0),
  );
  const next = s.times.flatMap((t) => {
    const [h, m] = t.split(':').map(Number);
    const at = new Cron(`${m} ${h} * * *`, { timezone, paused: true }).nextRun(from);
    return at ? [at.getTime()] : [];
  });
  return next.length ? Math.min(...next) : null;
}
