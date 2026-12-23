import { addDays, instantOf, isDay, minutesOf, timeOf, wallOf, weekday, ymd } from './time.ts';

/**
 * "Call the dentist tomorrow at 3pm" → a to-do with a day, a time and a reminder. Used by the
 * quick-add box (which shows what it understood while you type) and by whatever adds things
 * from outside. Words it doesn't know stay in the title, so nothing written is lost.
 */

export interface Quick {
  kind: 'task' | 'event' | 'note';
  title: string;
  day: string | null;
  time: string | null;
  /** How long, for something with an end. */
  minutes: number | null;
  rrule: string | null;
  /** Minutes before the start. */
  remind: number[];
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  other: 2,
};
const NUM = `\\d{1,3}|${Object.keys(NUMBERS)
  .filter((n) => n !== 'other')
  .join('|')}`;
const WD =
  'sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?';
const MON =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

const num = (s: string) => NUMBERS[s.toLowerCase()] ?? Number(s);
const wdOf = (s: string) => WEEKDAYS.findIndex((d) => d.startsWith(s.toLowerCase().slice(0, 3)));

/** "3", "3:30", "3pm" → HH:MM. Without am or pm, 1 to 6 are in the afternoon. */
function clock(h: string, m: string | undefined, half: string | undefined): string | null {
  let hour = Number(h);
  const min = Number(m ?? 0);
  if (min > 59) return null;
  const ap = half?.toLowerCase().replaceAll('.', '');
  if (ap) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ap.startsWith('p') ? 12 : 0);
  } else if (hour >= 1 && hour <= 6 && h.length < 2) hour += 12;
  return hour < 24 ? timeOf(hour * 60 + min) : null;
}

export interface QuickOptions {
  now: number;
  zone: string;
  /** 12/10 is the 12th of October. */
  dayFirst?: boolean;
}

export function parseQuick(input: string, { now, zone, dayFirst = false }: QuickOptions): Quick {
  const today = wallOf(now, zone);
  let text = ` ${input.replace(/\s+/g, ' ').trim()} `;
  let kind: Quick['kind'] | null = null;
  let asked = false;
  let day: string | null = null;
  let time: string | null = null;
  let minutes: number | null = null;
  let rrule: string | null = null;
  let weekdays: number[] = [];

  /** Take the first match out of the text, unless `use` turns it down. */
  const take = (re: RegExp, use: (m: RegExpExecArray) => boolean | void) => {
    const m = re.exec(text);
    if (!m || use(m) === false) return false;
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return true;
  };

  // A note is a note, whatever days it mentions.
  const note = /^ note(?: to self)?[:,]? (.+)$/i.exec(text);
  if (note)
    return {
      kind: 'note',
      title: note[1]!.trim(),
      day: null,
      time: null,
      minutes: null,
      rrule: null,
      remind: [],
    };
  take(
    /^ (?:please )?(?:remind me|reminder|set a reminder|don't forget)(?: to| about| that|:)? /i,
    () => {
      kind = 'task';
      asked = true;
    },
  );
  take(/^ (?:to-?do|task):? /i, () => {
    kind = 'task';
  });
  take(/^ (?:event|appointment):? /i, () => {
    kind = 'event';
  });

  // ---- repeats ----
  take(
    new RegExp(` (?:every|each) ((?:${WD})s?(?:(?:,| and|, and| &) (?:${WD})s?)*)(?=[ ,.])`, 'i'),
    (m) => {
      weekdays = [...m[1]!.matchAll(new RegExp(`\\b(${WD})`, 'gi'))].map((x) => wdOf(x[1]!));
      const codes = [...new Set(weekdays)].map((d) => CODES[d]);
      rrule = `FREQ=WEEKLY;BYDAY=${codes.join(',')}`;
    },
  );
  if (!rrule)
    take(/ (?:every (?:weekday|workday)|on weekdays)(?=[ ,.])/i, () => {
      weekdays = [1, 2, 3, 4, 5];
      rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    });
  if (!rrule)
    take(new RegExp(` every (?:(other|${NUM}) )?(day|week|month|year)s?(?=[ ,.])`, 'i'), (m) => {
      const n = m[1] ? num(m[1]) : 1;
      if (!n) return false;
      const freq = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[
        m[2]!.toLowerCase() as 'day'
      ];
      rrule = `FREQ=${freq}${n > 1 ? `;INTERVAL=${n}` : ''}`;
      return true;
    });
  if (!rrule)
    take(/ (daily|weekly|monthly|yearly|annually)(?=[ ,.]*$)/i, (m) => {
      const w = m[1]!.toUpperCase();
      rrule = `FREQ=${w === 'ANNUALLY' ? 'YEARLY' : w}`;
    });
  if (!rrule)
    take(/ every (morning|afternoon|evening|night)(?=[ ,.])/i, (m) => {
      rrule = 'FREQ=DAILY';
      time = partOfDay(m[1]!);
    });

  // ---- "in 20 minutes" ----
  take(
    new RegExp(` in (?:(half an|${NUM}) )(minute|min|hour|hr|day|week|month)s?(?=[ ,.])`, 'i'),
    (m) => {
      const unit = m[2]!.toLowerCase();
      if (/^(min|hour|hr)/.test(unit)) {
        const mins =
          m[1]!.toLowerCase() === 'half an' ? 30 : num(m[1]!) * (unit[0] === 'm' ? 1 : 60);
        // Up to the next whole minute, so "in 1 minute" isn't over before it's saved.
        const at = wallOf(Math.ceil((now + mins * 60_000) / 60_000) * 60_000, zone);
        day = at.day;
        time = at.time;
        return true;
      }
      if (/^half/i.test(m[1]!)) return false;
      const n = num(m[1]!);
      day =
        unit === 'month'
          ? addMonths(today.day, n)
          : addDays(today.day, unit === 'week' ? n * 7 : n);
      return true;
    },
  );

  // ---- times ----
  const T = '(\\d{1,2})(?::(\\d\\d))?';
  const AP = '([ap]\\.?m\\.?)';
  if (!time)
    take(
      new RegExp(` (?:from |at )?${T} ?${AP}? ?(?:-|–|to|until) ?${T} ?${AP}?(?=[ ,.])`, 'i'),
      (m) => {
        if (!m[3] && !m[6] && !(m[2] && m[5])) return false;
        const end = clock(m[4]!, m[5], m[6]);
        // "3-4pm": the start shares the end's half of the day, unless that puts it after the end.
        let start = clock(m[1]!, m[2], m[3] ?? m[6]);
        if (start && end && !m[3] && start > end) start = clock(m[1]!, m[2], 'am');
        if (!start || !end) return false;
        time = start;
        minutes = (minutesOf(end) - minutesOf(start) + 1440) % 1440 || null;
        return true;
      },
    );
  if (!time)
    take(new RegExp(` (?:at |by |@ ?)?${T} ?${AP}(?=[ ,.!?])`, 'i'), (m) => {
      time = clock(m[1]!, m[2], m[3]);
      return time !== null;
    });
  if (!time)
    take(/ (?:at |by |@ ?)?(\d{1,2}):(\d\d)(?=[ ,.!?])/i, (m) => {
      time = clock(m[1]!, m[2], undefined);
      return time !== null;
    });
  if (!time)
    take(/ (?:at|@) ?(\d{1,2})(?: o'?clock)?(?=[ ,.!?])/i, (m) => {
      time = clock(m[1]!, undefined, undefined);
      return time !== null;
    });
  if (!time)
    take(/ (?:at |by )(noon|midday|midnight)(?=[ ,.!?])/i, (m) => {
      time = m[1]!.toLowerCase() === 'midnight' ? '00:00' : '12:00';
    });

  // ---- days ----
  const pick = (d: string) => {
    if (!isDay(d)) return false;
    day = d;
    return true;
  };
  if (!day) take(/ (?:on |by )?(\d{4}-\d\d-\d\d)(?=[ ,.])/, (m) => pick(m[1]!));
  if (!day)
    take(/ (?:on |by )?(?:the )?day after tomorrow(?=[ ,.!?])/i, () => pick(addDays(today.day, 2)));
  if (!day)
    take(
      / (?:on |by )?(today|tonight|tomorrow|tmrw)(?: (morning|afternoon|evening|night))?(?=[ ,.!?])/i,
      (m) => {
        const w = m[1]!.toLowerCase();
        if (!time && (m[2] || w === 'tonight')) time = partOfDay(m[2] ?? 'night');
        return pick(addDays(today.day, w[2] === 'm' || w === 'tmrw' ? 1 : 0));
      },
    );
  const monthDay = (mon: string, d: string, y: string | undefined) => {
    const m = MONTHS.indexOf(mon.toLowerCase().slice(0, 3)) + 1;
    return pick(coming(m, Number(d), y));
  };
  /** That day this year, or next year once it's over. */
  const coming = (m: number, d: number, y: string | undefined) => {
    const year = y
      ? y.length === 2
        ? 2000 + Number(y)
        : Number(y)
      : Number(today.day.slice(0, 4));
    const s = ymd(year, m, d);
    return y || s >= today.day ? s : ymd(year + 1, m, d);
  };
  if (!day)
    take(
      new RegExp(
        ` (?:on |by )?(${MON})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?(?=[ ,.!?])`,
        'i',
      ),
      (m) => monthDay(m[1]!, m[2]!, m[3]),
    );
  if (!day)
    take(
      new RegExp(
        ` (?:on |by )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MON})(?: (\\d{4}))?(?=[ ,.!?])`,
        'i',
      ),
      (m) => monthDay(m[2]!, m[1]!, m[3]),
    );
  if (!day)
    take(/ (?:on |by )?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d\d))?(?=[ ,.!?])/, (m) => {
      const [a, b] = [Number(m[1]), Number(m[2])];
      return pick(dayFirst ? coming(b, a, m[3]) : coming(a, b, m[3]));
    });
  if (!day)
    take(/ (?:on |by )the (\d{1,2})(?:st|nd|rd|th)(?: of)?(?=[ ,.!?])/i, (m) => {
      const d = Number(m[1]);
      const s = `${today.day.slice(0, 8)}${String(d).padStart(2, '0')}`;
      if (isDay(s) && s >= today.day) return pick(s);
      const next = addMonths(`${today.day.slice(0, 8)}01`, 1);
      return pick(`${next.slice(0, 8)}${String(d).padStart(2, '0')}`);
    });
  if (!day && !weekdays.length)
    take(
      new RegExp(
        ` (?:on |by )?(next |this )?(${WD})(?: (morning|afternoon|evening|night))?(?=[ ,.!?])`,
        'i',
      ),
      (m) => {
        // Short names are also words ("sun", "sat", "wed"): they need "on", "next" or "this".
        if (m[2]!.length < 6 && !/^ (?:on|by|next|this) /i.test(m[0])) return false;
        const ahead = (wdOf(m[2]!) - weekday(today.day) + 7) % 7 || 7;
        if (!time && m[3]) time = partOfDay(m[3]);
        return pick(addDays(today.day, ahead));
      },
    );
  if (!day)
    take(/ next (week|month)(?=[ ,.!?])/i, (m) =>
      pick(m[1]!.toLowerCase() === 'week' ? addDays(today.day, 7) : addMonths(today.day, 1)),
    );
  if (!time)
    take(/ in the (morning|afternoon|evening)(?=[ ,.!?])/i, (m) => {
      time = partOfDay(m[1]!);
    });

  // ---- how long ----
  if (time && minutes === null)
    take(new RegExp(` for (half an|${NUM}) (minute|min|hour|hr)s?(?=[ ,.])`, 'i'), (m) => {
      const hour = /^h/i.test(m[2]!);
      minutes = /^half/i.test(m[1]!) ? 30 : num(m[1]!) * (hour ? 60 : 1);
    });

  if (!day && (time || rrule)) {
    // The next time the clock shows that.
    const over = time !== null && instantOf(today.day, time, zone) <= now;
    day = addDays(today.day, over ? 1 : 0);
  }
  if (day && weekdays.length) while (!weekdays.includes(weekday(day))) day = addDays(day, 1);

  const title = text
    .replace(/\s+/g, ' ')
    .replace(/ ([,.!?])/g, '$1')
    .replace(/^[\s,.]+|[\s,]+$/g, '')
    .replace(/ (?:on|at|by)$/i, '')
    .replace(asked ? /^(?:to|about|that) /i : /^$/, '');
  return {
    kind: kind ?? (minutes ? 'event' : 'task'),
    title: title ? title[0]!.toUpperCase() + title.slice(1) : input.trim(),
    day,
    time,
    minutes: kind === 'task' ? null : minutes,
    rrule,
    remind: day ? [0] : [],
  };
}

function partOfDay(word: string): string {
  return { morning: '09:00', afternoon: '14:00', evening: '19:00', night: '20:00' }[
    word.toLowerCase() as 'morning'
  ];
}

/** The same day some months on, or that month's last. */
export function addMonths(day: string, n: number): string {
  const m = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + n;
  const first = ymd(Math.floor(m / 12), (m % 12) + 1, 1);
  const last = Number(
    addDays(
      m % 12 === 11 ? ymd(Math.floor(m / 12) + 1, 1, 1) : ymd(Math.floor(m / 12), (m % 12) + 2, 1),
      -1,
    ).slice(8),
  );
  return `${first.slice(0, 8)}${String(Math.min(Number(day.slice(8)), last)).padStart(2, '0')}`;
}
