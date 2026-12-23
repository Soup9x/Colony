import type { AttentionEntry, AttentionList } from '@colony/sdk';
import { z } from 'zod';
import type { ModuleManager } from '../modules/manager.js';
import type { AttentionService } from './attention.js';
import type { Caller, ContributionService } from './contributions.js';

/**
 * One person's Colony at a glance, for a small screen away from home: a phone's widget, which
 * CarPlay shows too (ARCHITECTURE §5.12, docs/PHONE_WIDGET.md). Is anything wrong, what's next
 * on their calendar, and the drive. Each part comes from a module that may not be installed;
 * a part that is missing or fails is left out and never holds up the others.
 */

export const GLANCE_LIMITS = {
  /** iOS gives a widget little time, so a slow part is left out. Commute may take 9 s. */
  partMs: 10_000,
  title: 120,
  detail: 200,
  /** An older drive time says nothing about the traffic now. */
  driveMs: 45 * 60_000,
};

export interface Glance {
  at: string;
  home: {
    /** `unknown`: Colony couldn't find out. */
    state: 'ok' | 'warning' | 'critical' | 'unknown';
    /** The most pressing problem. */
    title: string | null;
    detail: string | null;
    /** How many problems there are in all. */
    problems: number;
    /** Modules that couldn't say whether something is wrong. */
    unchecked: string[];
  };
  next: GlanceNext | null;
  drive: { to: string; minutes: number; usualMinutes: number | null; at: string } | null;
}

export interface GlanceNext {
  kind: 'event' | 'task';
  title: string;
  /** On the clock of Colony's time zone. */
  day: string;
  /** Null when it has a day but no time. */
  start: string | null;
  when: 'now' | 'today' | 'tomorrow' | 'overdue';
}

const Text = z.string().trim().min(1);
const Ms = z.number().min(0).max(8.64e15);
const Event = z.object({
  kind: z.string(),
  title: z.string(),
  day: z.string(),
  time: z.string().nullable(),
  start: Ms,
  end: Ms,
  done: z.boolean().optional(),
});
const Task = z.object({
  title: z.string(),
  day: z.string().nullable(),
  time: z.string().nullable(),
  due: Ms.nullable(),
  done: z.boolean().optional(),
});
/** What the service `planner-day@1` answers, as far as it's used here. */
const Day = z.object({
  today: z.string(),
  events: z.array(Event),
  tomorrow: z.array(Event),
  tasks: z.array(Task),
});
/** What the service `commute@1` answers. */
const Drive = z.object({
  to: Text,
  minutes: z.number().min(0).max(1440),
  usualMinutes: z.number().min(0).max(1440).nullish(),
  at: z.iso.datetime({ offset: true }),
});

/**
 * What comes next: the next thing with a time today, then what is on now, then what has only
 * a day or is overdue, then tomorrow.
 */
export function nextUp(raw: unknown, now: number): GlanceNext | null {
  const d = Day.parse(raw);
  const of = (
    kind: GlanceNext['kind'],
    x: { title: string; time: string | null },
    day: string,
    start: number | null,
    when: GlanceNext['when'],
  ): GlanceNext => ({
    kind,
    title: x.title.trim().slice(0, GLANCE_LIMITS.title),
    day,
    start: x.time && start !== null ? new Date(start).toISOString() : null,
    when,
  });
  // To-dos have a list of their own.
  const events = (list: z.infer<typeof Event>[]) =>
    list.filter((e) => e.kind !== 'task' && !e.done && e.title.trim());
  const tasks = d.tasks.filter((x) => !x.done && x.title.trim());
  const today = events(d.events).filter((e) => e.end > now);
  const byStart = (a: GlanceNext, b: GlanceNext) => a.start!.localeCompare(b.start!);

  const timed = [
    ...today
      .filter((e) => e.time && e.start > now)
      .map((e) => of('event', e, e.day, e.start, 'today')),
    ...tasks
      .filter((x) => x.time && x.due !== null && x.due > now)
      .map((x) => of('task', x, x.day ?? d.today, x.due, 'today')),
  ].sort(byStart);
  if (timed[0]) return timed[0];

  const on = today.find((e) => e.time);
  if (on) return of('event', on, on.day, on.start, 'now');

  const late = tasks.find((x) => x.due !== null && x.due <= now);
  if (late) return of('task', late, late.day ?? d.today, late.due, 'overdue');
  const due = tasks.find((x) => x.day);
  if (due) return of('task', due, due.day!, null, 'today');
  const allDay = today[0];
  if (allDay) return of('event', allDay, allDay.day, null, 'today');

  const tomorrow = events(d.tomorrow);
  const first = tomorrow.filter((e) => e.time).sort((a, b) => a.start - b.start)[0] ?? tomorrow[0];
  return first ? of('event', first, first.day, first.start, 'tomorrow') : null;
}

export function driveOf(raw: unknown, now: number): Glance['drive'] {
  if (raw === null || raw === undefined) return null;
  const d = Drive.parse(raw);
  if (now - Date.parse(d.at) > GLANCE_LIMITS.driveMs) return null;
  return {
    to: d.to.slice(0, 60),
    minutes: Math.round(d.minutes),
    usualMinutes: d.usualMinutes == null ? null : Math.round(d.usualMinutes),
    at: new Date(d.at).toISOString(),
  };
}

/** How the attention items of the Severe weather module start. */
const WEATHER = 'severe-weather:';

export function homeOf(list: Pick<AttentionList, 'items' | 'more' | 'unchecked'>): Glance['home'] {
  // The core sorts them worst first; a weather warning is what a driver has to know before that.
  const top: AttentionEntry | undefined =
    list.items.find((i) => i.severity === 'critical' && i.key.startsWith(WEATHER)) ?? list.items[0];
  let title = top?.title;
  let detail = top?.detail;
  // "Tornado Warning until 6:45 PM": a small screen needs the name and the time apart.
  const weather = top?.key.startsWith(WEATHER) && /^(.+?) ((?:until|from) .+)$/.exec(top.title);
  if (weather) [, title, detail] = weather;
  return {
    state: top ? top.severity : 'ok',
    title: title?.slice(0, GLANCE_LIMITS.title) ?? null,
    detail: detail?.slice(0, GLANCE_LIMITS.detail) ?? null,
    problems: list.items.length + list.more,
    unchecked: list.unchecked,
  };
}

export class GlanceService {
  constructor(
    private readonly d: {
      modules: ModuleManager;
      attention: AttentionService;
      contributions: ContributionService;
      log: { warn(o: object, m?: string): void };
    },
    private readonly now: () => number = Date.now,
  ) {}

  async forUser(user: Caller): Promise<Glance> {
    const [home, next, drive] = await Promise.all([
      this.part('home', async () => homeOf(await this.problems(user))),
      this.part('next', async () =>
        this.fromService('planner-day@1', 'today', user, (raw) => nextUp(raw, this.now())),
      ),
      this.part('drive', async () =>
        this.fromService('commute@1', 'current', user, (raw) => driveOf(raw, this.now())),
      ),
    ]);
    return {
      at: new Date(this.now()).toISOString(),
      home: home ?? { state: 'unknown', title: null, detail: null, problems: 0, unchecked: [] },
      next,
      drive,
    };
  }

  /** The list as the Needs attention widget shows it: without the lines an admin hid. */
  private async problems(
    user: Caller,
  ): Promise<Pick<AttentionList, 'items' | 'more' | 'unchecked'>> {
    if (this.d.modules.supervisor.worker('attention')) {
      try {
        return (await this.d.contributions.widgetData(
          'attention.list',
          {},
          { widgetId: 'glance', actor: user },
        )) as AttentionList;
      } catch (err) {
        this.d.log.warn({ err }, 'glance: the hidden lines could not be left out');
      }
    }
    return this.d.attention.list();
  }

  private async fromService<T>(
    ref: string,
    method: string,
    user: Caller,
    read: (raw: unknown) => T,
  ): Promise<T | null> {
    if (!this.d.modules.findProvider(ref)) return null;
    return read(await this.d.modules.callService(ref, method, null, user, GLANCE_LIMITS.partMs));
  }

  /** Null when it fails or takes too long. */
  private async part<T>(name: string, run: () => Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Took too long.')), GLANCE_LIMITS.partMs);
        }),
      ]);
    } catch (err) {
      this.d.log.warn({ err, part: name }, 'glance: a part was left out');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
