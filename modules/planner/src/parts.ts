import type { Home } from './backend.ts';
import { parseQuick } from './quick.ts';
import { describeRule } from './repeat.ts';
import type { Entry, Note, Task } from './store.ts';
import { addMonths } from './quick.ts';
import { addDays, weekday } from './time.ts';
import {
  clock,
  colorOf,
  dayName,
  dayText,
  h,
  icon,
  longDay,
  ring,
  when,
  type PlannerElement,
} from './ui.ts';

/** The pieces that both the page and the widgets show. */

export interface Opens {
  entry(e: Entry): void;
  item(id: string, key?: string): void;
  create(kind: 'task' | 'event' | 'note', day?: string, time?: string): void;
}

// ---- quick add -------------------------------------------------------------------------------

/** "Call the dentist tomorrow at 3pm": says what it understood while you type. */
export function quickAdd(host: PlannerElement, kind: 'task' | 'note', getHome: () => Home | null) {
  const input = h('input', {
    label: kind === 'note' ? 'New note' : 'New to-do or reminder',
    attrs: {
      type: 'text',
      maxlength: '1000',
      autocomplete: 'off',
      placeholder: kind === 'note' ? 'Write something down…' : 'Remind me to… tomorrow at 3pm',
    },
  });
  const go = h(
    'button',
    { label: 'Add', attrs: { type: 'submit', disabled: true } },
    icon('right', 16),
  );
  const form = h('form', { class: 'add' }, icon(kind === 'note' ? 'note' : 'plus'), input, go);
  const read = h('div', { class: 'read', attrs: { 'aria-live': 'polite', hidden: true } });
  const understand = () => {
    go.toggleAttribute('disabled', !input.value.trim());
    read.hidden = true;
    const home = getHome();
    if (kind === 'note' || !home || !input.value.trim()) return;
    const q = parseQuick(input.value, {
      now: Date.now(),
      zone: home.zone,
      dayFirst: /^DD/.test(host.format?.prefs?.dateFormat ?? ''),
    });
    if (q.kind !== 'note' && !q.day) return;
    read.hidden = false;
    read.replaceChildren(
      ...(q.kind === 'note'
        ? [h('span', null, icon('note', 13), 'Note')]
        : [
            h(
              'span',
              null,
              icon('calendar', 13),
              `${dayName(q.day!, host.today)}${q.time ? `, ${clock(q.time, host.format)}` : ''}`,
            ),
            q.rrule ? h('span', null, icon('repeat', 13), describeRule(q.rrule)) : '',
            h('span', { class: 'clip soft', text: q.title }),
          ]),
    );
  };
  input.addEventListener('input', understand);
  let busy = false;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    busy = true;
    void host.act('add', { text, ...(kind === 'note' ? { kind } : {}) }).then((r) => {
      busy = false;
      if (!r) return;
      input.value = '';
      understand();
      host.say(kind === 'note' ? 'Noted.' : `Added: ${r.message}`);
    });
  });
  return { form, read, input };
}

// ---- reminders that went off -----------------------------------------------------------------

export function dueList(host: PlannerElement, home: Home, open: Opens): HTMLElement[] {
  return home.due.map((d) => {
    const later = h('div', { class: 'acts', attrs: { hidden: true } });
    const put = (minutes?: number) =>
      void host.act('dismiss', { alert: d.alert, ...(minutes ? { minutes } : {}) });
    for (const [text, minutes] of [
      ['10 min', 10],
      ['1 hour', 60],
      ['3 hours', 180],
      ['1 day', 1440],
    ] as const)
      later.append(
        h('button', {
          class: 'mini',
          text,
          key: `s${minutes}-${d.alert}`,
          onclick: () => put(minutes),
        }),
      );
    const time = d.time ? clock(d.time, host.format) : '';
    return h(
      'div',
      { class: 'bell', attrs: { role: 'group', 'aria-label': `Reminder: ${d.title}` } },
      icon('bell', 18),
      h(
        'button',
        { class: 'what', key: `d-${d.alert}`, onclick: () => open.item(d.id, d.key) },
        h('b', { text: d.title }),
        h('span', {
          class: 'soft xs',
          text: [dayName(d.day, host.today), time].filter(Boolean).join(', '),
        }),
      ),
      h(
        'div',
        { class: 'acts' },
        d.kind === 'task'
          ? h('button', {
              class: 'mini main',
              text: 'Done',
              key: `ok-${d.alert}`,
              onclick: () => void host.act('done', { id: d.id, key: d.key }),
            })
          : null,
        h('button', {
          class: 'mini',
          text: 'Later',
          key: `later-${d.alert}`,
          onclick: () => (later.hidden = !later.hidden),
        }),
        h(
          'button',
          { class: 'ib', label: 'Dismiss', key: `x-${d.alert}`, onclick: () => put() },
          icon('close', 14),
        ),
      ),
      later,
    );
  });
}

// ---- to-dos ----------------------------------------------------------------------------------

export function taskRow(host: PlannerElement, t: Task, open: Opens): HTMLElement {
  const late = !t.done && t.due !== null && t.due < Date.now();
  const tick = h(
    'button',
    {
      class: 'tick',
      label: `Done: ${t.title}`,
      key: `t-${t.id}`,
      attrs: { role: 'checkbox', 'aria-checked': String(t.done) },
      onclick: () => {
        // At once; the list follows when Colony has it.
        tick.setAttribute('aria-checked', String(!t.done));
        row.classList.toggle('done', !t.done);
        void host.act('done', { id: t.id, key: t.key, done: !t.done }).then((r) => {
          if (r) return;
          tick.setAttribute('aria-checked', String(t.done));
          row.classList.toggle('done', t.done);
        });
      },
    },
    icon('check', 12),
  );
  const due = t.day
    ? [dayName(t.day, host.today), t.time ? clock(t.time, host.format) : '']
        .filter(Boolean)
        .join(', ')
    : '';
  const meta = [
    due
      ? h('span', { class: late ? 'late' : '' }, icon(t.remind ? 'bell' : 'calendar', 12), due)
      : null,
    t.rrule ? h('span', { title: describeRule(t.rrule) }, icon('repeat', 12)) : null,
    t.shared ? h('span', null, icon('people', 12), t.mine ? 'Shared' : `From ${t.by}`) : null,
    t.body ? h('span', { title: t.body }, icon('note', 12)) : null,
  ].filter((x) => !!x);
  const row = h(
    'div',
    { class: `task${t.done ? ' done' : ''}${t.color ? '' : ' plain'}`, style: colorOf(t) },
    tick,
    h(
      'button',
      { class: 'open', key: `o-${t.id}`, onclick: () => open.item(t.id, t.key) },
      h('div', { class: 'name', text: t.title }),
      meta.length ? h('div', { class: 'meta' }, ...meta) : null,
    ),
  );
  return row;
}

export interface Groups {
  late: Task[];
  today: Task[];
  next: Task[];
  someday: Task[];
  done: Task[];
}

export function grouped(tasks: Task[], today: string): Groups {
  const g: Groups = { late: [], today: [], next: [], someday: [], done: [] };
  const now = Date.now();
  for (const t of tasks) {
    if (t.done) g.done.push(t);
    else if (t.due !== null && t.due < now) g.late.push(t);
    else if (!t.day) g.someday.push(t);
    else (t.day <= today ? g.today : g.next).push(t);
  }
  const byDue = (a: Task, b: Task) => Number(b.pinned) - Number(a.pinned) || a.due! - b.due!;
  g.late.sort(byDue);
  g.today.sort(byDue);
  g.next.sort(byDue);
  g.someday.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  g.done.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return g;
}

const NAMES: Record<keyof Groups, string> = {
  late: 'Overdue',
  today: 'Today',
  next: 'Coming up',
  someday: 'Whenever',
  done: 'Done',
};

export function taskGroups(
  host: PlannerElement,
  tasks: Task[],
  open: Opens,
  which: (keyof Groups)[] = ['late', 'today', 'next', 'someday', 'done'],
): HTMLElement[] {
  const g = grouped(tasks, host.today);
  return which
    .filter((k) => g[k].length)
    .flatMap((k) => [
      h('div', { class: `group ${k}` }, NAMES[k], h('i', { text: String(g[k].length) })),
      ...g[k].slice(0, k === 'done' ? 20 : 500).map((t) => taskRow(host, t, open)),
    ]);
}

/** How today is going: what was due and is ticked off, out of all of it. */
export function todayRing(home: Home, today: string, size?: number) {
  const g = grouped(home.tasks, today);
  const done = home.tasks.filter(
    (t) =>
      t.done &&
      (t.day === today ||
        (t.doneAt && t.doneAt > new Date(Date.now() - 18 * 3_600_000).toISOString())),
  ).length;
  const left = g.late.length + g.today.length;
  return { left, done, svg: ring(done + left ? done / (done + left) : 0, size) };
}

// ---- things on days --------------------------------------------------------------------------

export function entryRow(host: PlannerElement, e: Entry, day: string, open: Opens): HTMLElement {
  const now = Date.now();
  const timed = !!e.time;
  const running = timed && e.kind === 'event' && e.start <= now && now < e.end;
  const over = (timed ? Math.max(e.end, e.start) : e.end) < now && !(e.kind === 'task' && !e.done);
  let time = when(e, host.format);
  if (e.endDay > e.day) {
    if (day > e.day && day < e.endDay) time = 'All day';
    else if (day === e.endDay && day !== e.day)
      time = e.endTime ? `Until ${clock(e.endTime, host.format)}` : 'Last day';
    else if (day === e.day && !e.time) time = `Until ${dayName(e.endDay, host.today)}`;
  }
  return h(
    'button',
    {
      class: `entry${e.kind === 'task' ? ` task-entry${e.color ? '' : ' plain'}` : ''}${over ? ' over' : ''}${e.done ? ' done' : ''}`,
      style: colorOf(e),
      key: `e-${e.id}-${e.key}-${day}`,
      onclick: () => open.entry(e),
    },
    h('span', { class: 'bar' }),
    h(
      'span',
      { style: { 'min-width': '0', flex: '1' } },
      h('div', { class: 'name', text: e.title }),
      h(
        'div',
        { class: 'meta' },
        running ? h('span', { class: 'now', text: 'Now' }) : null,
        time ? h('span', { text: time }) : null,
        e.repeats ? h('span', null, icon('repeat', 11)) : null,
        e.where ? h('span', { class: 'clip', title: e.where }, icon('place', 11), e.where) : null,
        e.shared ? h('span', null, icon('people', 11), e.mine ? 'Shared' : `From ${e.by}`) : null,
      ),
    ),
  );
}

export const on = (entries: Entry[], day: string) =>
  entries.filter((e) => e.day <= day && e.endDay >= day);

/** The days of a month's page, whole weeks. */
export function monthDays(month: string, start: number): string[] {
  const first = `${month}-01`;
  const from = addDays(first, -((weekday(first) - start + 7) % 7));
  const next = addMonths(first, 1);
  const out: string[] = [];
  for (let d = from; d < next || out.length % 7; d = addDays(d, 1)) out.push(d);
  return out;
}

export interface MonthView {
  month: string;
  start: number;
  entries: Entry[];
  picked: string | null;
  /** How much height a day has for lines, in pixels; 0 shows dots. */
  room: number;
  pick(day: string): void;
  add?(day: string): void;
}

const LINE = 22;
const MORE = 15;

export function monthGrid(host: PlannerElement, v: MonthView, open: Opens): HTMLElement[] {
  const days = monthDays(v.month, v.start);
  const out: HTMLElement[] = days
    .slice(0, 7)
    .map((d) =>
      h('div', { class: 'wd', text: dayText(d, { weekday: v.room ? 'short' : 'narrow' }) }),
    );
  // Long things first, so that their bars line up from day to day.
  const long = (e: Entry) => e.endDay > e.day;
  for (const [i, d] of days.entries()) {
    const list = on(v.entries, d).sort((a, b) => Number(long(b)) - Number(long(a)));
    const fits = Math.floor((v.room - (list.length * LINE > v.room ? MORE : 0)) / LINE);
    const cell = h('div', {
      class: `cell${d.slice(0, 7) === v.month ? '' : ' off'}${d === host.today ? ' today' : ''}${d === v.picked ? ' picked' : ''}`,
      onclick: () => v.pick(d),
    });
    if (v.add) cell.addEventListener('dblclick', () => v.add!(d));
    const n = list.length;
    cell.append(
      h('button', {
        class: 'num',
        text: String(Number(d.slice(8))),
        key: `m-${d}`,
        label: `${longDay(d)}${n ? `, ${n} ${n === 1 ? 'item' : 'items'}` : ''}`,
        attrs: { 'aria-current': d === host.today ? 'date' : null },
      }),
    );
    if (!v.room) {
      cell.append(
        h(
          'div',
          { class: 'dots' },
          ...list
            .slice(0, 3)
            .map((e) =>
              h('i', { class: e.kind === 'task' && !e.color ? 'plain' : '', style: colorOf(e) }),
            ),
        ),
      );
    } else {
      for (const e of list.slice(0, Math.max(0, fits))) {
        const from = e.day < d;
        const to = e.endDay > d;
        const kind =
          e.kind === 'task'
            ? ` todo timed${e.done ? ' done' : ''}${e.color ? '' : ' plain'}`
            : e.time && !long(e)
              ? ' timed'
              : '';
        cell.append(
          h(
            'button',
            {
              class: `chip${kind}${from ? ' from' : ''}${to ? ' to' : ''}`,
              style: colorOf(e),
              title: [e.title, when(e, host.format)].filter(Boolean).join('\n'),
              attrs: { tabindex: '-1' },
              onclick: (ev) => {
                ev.stopPropagation();
                open.entry(e);
              },
            },
            h('span', { text: from && i % 7 ? '\u00a0' : e.title }),
          ),
        );
      }
      if (n > fits)
        cell.append(h('div', { class: 'more', text: `+${n - Math.max(0, fits)} more` }));
    }
    out.push(cell);
  }
  return out;
}

// ---- notes -----------------------------------------------------------------------------------

export function noteCard(host: PlannerElement, n: Note, open: Opens): HTMLElement {
  const by = n.shared ? (n.mine ? 'Shared' : `From ${n.by}`) : '';
  return h(
    'button',
    {
      class: `note${n.color ? '' : ' plain'}`,
      style: colorOf(n),
      key: `n-${n.id}`,
      onclick: () => open.item(n.id),
    },
    n.title ? h('b', { text: n.title }) : null,
    n.body ? h('div', { class: 'body', text: n.body }) : null,
    h(
      'div',
      { class: 'foot' },
      n.pinned ? icon('pin', 12) : null,
      h('span', { text: host.format?.relative(n.updatedAt) ?? '' }),
      by ? icon('people', 12) : null,
      by ? h('span', { class: 'clip', text: by }) : null,
    ),
  );
}
