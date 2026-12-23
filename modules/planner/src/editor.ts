import type { FullItem } from './backend.ts';
import { addMonths } from './quick.ts';
import { describeRule, parseRule, untilDay, untilPart } from './repeat.ts';
import { COLORS, type Draft, type Entry, type Kind } from './store.ts';
import { addDays, dayNumber, isDay, isTime, minutesOf, timeOf, wallOf, weekday } from './time.ts';
import { clock, colorOf, dayText, h, icon, longDay, when, type PlannerElement } from './ui.ts';

/** The window for one item: making it, changing it, deleting it. */

export function modal(host: ShadowRoot, heading: string, width = '480px') {
  const back = host.activeElement;
  const box = h('colony-modal', { attrs: { heading, width } });
  const body = h('div', { class: 'form' });
  const foot = h('div', { class: 'form foot', attrs: { slot: 'footer' } });
  box.append(body, foot);
  const close = () => box.removeAttribute('open');
  const gone = () => {
    box.remove();
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  };
  box.addEventListener('colony-close', gone);
  host.append(box);
  box.setAttribute('open', '');
  return {
    box,
    body,
    foot,
    close: () => {
      close();
      gone();
    },
  };
}

export const button = (
  text: string,
  variant: 'primary' | 'secondary' | 'ghost' | 'danger',
  onclick: () => void,
) => {
  const b = h('colony-button', { attrs: { variant }, text });
  b.addEventListener('click', onclick);
  return b;
};

/** One of a few. */
export function segmented<T extends string>(
  label: string,
  options: readonly (readonly [T, string])[],
  value: T,
  pick: (v: T) => void,
): HTMLElement {
  const seg = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': label } });
  for (const [id, text] of options)
    seg.append(
      h('button', {
        text,
        key: `seg-${id}`,
        attrs: { 'aria-pressed': String(id === value) },
        onclick: () => pick(id),
      }),
    );
  return seg;
}

const field = (label: string, ...inside: (Node | null | false)[]) =>
  h('div', { class: 'f' }, h('span', { class: 'l', text: label }), ...inside);

const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const nthOf = (day: string) => Math.ceil(Number(day.slice(8)) / 7);

/** The rhythms that need no form of their own. */
const presets = (day: string): [string, string][] => {
  const wd = CODES[weekday(day)]!;
  return [
    '',
    'FREQ=DAILY',
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    `FREQ=WEEKLY;BYDAY=${wd}`,
    `FREQ=WEEKLY;INTERVAL=2;BYDAY=${wd}`,
    `FREQ=MONTHLY;BYMONTHDAY=${Number(day.slice(8))}`,
    ...(nthOf(day) < 5 ? [`FREQ=MONTHLY;BYDAY=${nthOf(day)}${wd}`] : []),
    'FREQ=YEARLY',
  ].map((r) => [r, r ? cap(describeRule(r)) : "Doesn't repeat"]);
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface Custom {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  every: number;
  on: Set<number>;
}

const REMIND_TIMED: [number, string][] = [
  [0, 'On time'],
  [10, '10 min before'],
  [30, '30 min before'],
  [60, '1 hour before'],
  [1440, '1 day before'],
];

export interface EditorOptions {
  item?: FullItem;
  /** Which occurrence was opened. */
  key?: string;
  kind?: Kind;
  day?: string;
  time?: string;
  morning: string;
}

const remindText = (m: number) =>
  m % 1440 === 0
    ? `${m / 1440} days before`
    : m % 60 === 0
      ? `${m / 60} hours before`
      : `${m} min before`;

export function openEditor(host: PlannerElement, root: ShadowRoot, o: EditorOptions): void {
  const { item } = o;
  const today = host.today;
  const f = host.format;
  const d: Draft = item
    ? { ...item, remind: [...item.remind] }
    : {
        kind: o.kind ?? 'task',
        title: '',
        body: '',
        day: o.day ?? (o.kind === 'event' ? today : null),
        time: o.time ?? null,
        minutes: 60,
        days: 1,
        rrule: null,
        remind: o.day || o.kind === 'event' ? [o.time && o.kind === 'event' ? 10 : 0] : [],
        color: null,
        pinned: false,
        shared: false,
      };
  if (d.kind === 'event' && d.minutes === 0 && !d.time) d.minutes = 60;
  const key = item?.rrule ? o.key : undefined;
  let only = false;
  const first = { day: d.day, time: d.time };
  // Someone who never touched the reminders gets the fitting one for what they choose.
  let remindTouched = !!item;
  /** A time the person didn't choose: it only makes sense for an event. */
  let offered: string | null = null;
  if (!item && d.kind === 'event' && !d.time) {
    d.time = nextHour(d.day);
    d.remind = [10];
    offered = d.time;
  }
  let custom: Custom | null = null;
  let ends: 'never' | 'on' | 'after' = 'never';
  let endDay = '';
  let count = 10;
  let rule = '';
  if (d.rrule) {
    const p = parseRule(d.rrule);
    endDay = (p && untilDay(p, host.home?.zone ?? 'UTC')) ?? '';
    count = p?.count ?? 10;
    ends = endDay ? 'on' : p?.count ? 'after' : 'never';
    rule = d.rrule
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter((x) => !/^(UNTIL|COUNT)=/i.test(x))
      .join(';');
  }

  const heading = (k: Kind) => ({ task: 'to-do', event: 'event', note: 'note' })[k];
  const m = modal(root, item ? `Edit ${heading(d.kind)}` : 'New', '520px');
  const err = h('div', { class: 'err', attrs: { role: 'alert' } });

  const title = h('input', {
    class: 'big',
    label: 'Title',
    attrs: { type: 'text', maxlength: '300', autocomplete: 'off' },
  });
  title.value = d.title;
  title.addEventListener('input', () => (d.title = title.value));
  const body = h('textarea', { label: 'Text', attrs: { maxlength: '8000' } });
  body.value = d.body;
  body.addEventListener('input', () => (d.body = body.value));

  const rest = h('div', { class: 'form' });
  const inner = h('form', null);
  rest.append(inner);
  inner.addEventListener('submit', (e) => {
    e.preventDefault();
    void save();
  });

  /** The next full hour today, nine o'clock on another day. */
  function nextHour(day: string | null) {
    const now = wallOf(Date.now(), host.home?.zone ?? 'UTC');
    return day === now.day && now.time < '23'
      ? timeOf((Number(now.time.slice(0, 2)) + 1) * 60)
      : '09:00';
  }

  const setDay = (day: string | null) => {
    const had = !!d.day;
    d.day = day;
    if (!day) {
      d.time = null;
      rule = '';
      custom = null;
    }
    if (!remindTouched) d.remind = day ? [d.time && d.kind === 'event' ? 10 : 0] : [];
    else if (!had && day && !d.remind.length) d.remind = [0];
    // "Every Monday" follows a move to Tuesday, as people expect.
    draw();
  };
  const dateInput = (value: string | null, label: string, change: (v: string | null) => void) => {
    const i = h('input', { label, key: label, attrs: { type: 'date' } });
    i.value = value ?? '';
    i.addEventListener('change', () => change(isDay(i.value) ? i.value : null));
    return i;
  };
  const timeInput = (value: string | null, label: string, change: (v: string | null) => void) => {
    const i = h('input', { label, key: label, attrs: { type: 'time' } });
    i.value = value ?? '';
    i.addEventListener('change', () => change(isTime(i.value) ? i.value : null));
    return i;
  };
  const tags = (list: [string, boolean, () => void][], group: string) =>
    h(
      'div',
      { class: 'tags', attrs: { role: 'group', 'aria-label': group } },
      ...list.map(([text, on, click]) =>
        h('button', {
          text,
          key: `${group}-${text}`,
          attrs: { 'aria-pressed': String(on) },
          onclick: () => {
            click();
            draw();
          },
        }),
      ),
    );

  const whenFields = (): Node[] => {
    const out: Node[] = [];
    const weekend = addDays(today, (6 - weekday(today) + 7) % 7 || 7);
    if (d.kind === 'task')
      out.push(
        field(
          'When',
          tags(
            [
              ['No date', !d.day, () => setDay(null)],
              ['Today', d.day === today, () => setDay(today)],
              ['Tomorrow', d.day === addDays(today, 1), () => setDay(addDays(today, 1))],
              ['Saturday', d.day === weekend, () => setDay(weekend)],
              ['In a week', d.day === addDays(today, 7), () => setDay(addDays(today, 7))],
              ['In a month', d.day === addMonths(today, 1), () => setDay(addMonths(today, 1))],
            ],
            'When',
          ),
        ),
      );
    const setTime = (t: string | null) => {
      d.time = t;
      if (t && !d.day) d.day = today;
      if (!remindTouched && d.day) d.remind = [t && d.kind === 'event' ? 10 : 0];
      draw();
    };
    if (d.kind === 'event')
      out.push(
        segmented(
          'Time',
          [
            ['timed', 'At a time'],
            ['all', 'All day'],
          ] as const,
          d.time ? 'timed' : 'all',
          (v) => setTime(v === 'timed' ? nextHour(d.day) : null),
        ),
      );
    const line = h(
      'div',
      { class: 'line' },
      field('Day', dateInput(d.day, 'Day', setDay)),
      (d.kind === 'task' || d.time) &&
        field(
          d.kind === 'event' ? 'From' : 'Time (optional)',
          timeInput(d.time, 'Time', (t) => (t || d.kind === 'task') && setTime(t)),
        ),
    );
    if (d.kind === 'event' && d.time) {
      const from = minutesOf(d.time);
      line.append(
        field(
          'To',
          timeInput(timeOf((from + d.minutes) % 1440), 'End', (t) => {
            if (!t) return;
            // An end before the start is on the next day.
            d.minutes = (minutesOf(t) - from + 1440) % 1440;
            draw();
          }),
        ),
      );
    } else if (d.kind === 'event' && d.day) {
      line.append(
        field(
          'Last day',
          dateInput(addDays(d.day, d.days - 1), 'Last day', (v) => {
            if (v && d.day) d.days = Math.max(1, dayNumber(v) - dayNumber(d.day) + 1);
            draw();
          }),
        ),
      );
    }
    out.push(line);
    if (d.kind === 'event' && d.time && minutesOf(d.time) + d.minutes > 1440)
      out.push(h('p', { class: 'soft xs', text: 'Ends on the next day.' }));
    return out;
  };

  const repeatFields = (day: string): Node[] => {
    const list = presets(day);
    const select = h('select', { label: 'Repeat', key: 'repeat' });
    const known = list.some(([r]) => r === rule);
    for (const [r, text] of list) select.append(h('option', { text, attrs: { value: r } }));
    if (!known && !custom)
      select.append(h('option', { text: cap(describeRule(rule)), attrs: { value: rule } }));
    select.append(h('option', { text: 'Something else…', attrs: { value: 'custom' } }));
    select.value = custom ? 'custom' : rule;
    select.addEventListener('change', () => {
      if (select.value === 'custom') {
        custom = { freq: 'WEEKLY', every: 1, on: new Set([weekday(day)]) };
        fromCustom(day);
      } else {
        custom = null;
        rule = select.value;
      }
      draw();
    });
    const out: Node[] = [];
    const line = h('div', { class: 'line' }, field('Repeat', select));
    out.push(line);
    if (custom) {
      const c = custom;
      const every = h('input', {
        label: 'Every',
        key: 'every',
        attrs: { type: 'number', min: '1', max: '99' },
      });
      every.value = String(c.every);
      every.addEventListener('change', () => {
        c.every = Math.min(99, Math.max(1, Math.round(Number(every.value)) || 1));
        fromCustom(day);
        draw();
      });
      const unit = h('select', { label: 'Unit', key: 'unit' });
      for (const [v, one, many] of [
        ['DAILY', 'day', 'days'],
        ['WEEKLY', 'week', 'weeks'],
        ['MONTHLY', 'month', 'months'],
        ['YEARLY', 'year', 'years'],
      ] as const)
        unit.append(h('option', { text: c.every === 1 ? one : many, attrs: { value: v } }));
      unit.value = c.freq;
      unit.addEventListener('change', () => {
        c.freq = unit.value as Custom['freq'];
        fromCustom(day);
        draw();
      });
      const row = h('div', { class: 'line' }, field('Every', every), field('\u00a0', unit));
      row.firstElementChild!.setAttribute('style', 'flex: 0 0 auto');
      out.push(row);
      if (c.freq === 'WEEKLY')
        out.push(
          tags(
            [1, 2, 3, 4, 5, 6, 0].map((n) => [
              // 4 January 1970 was a Sunday.
              dayText(addDays('1970-01-04', n), { weekday: 'short' }),
              c.on.has(n),
              () => {
                if (!c.on.delete(n)) c.on.add(n);
                if (!c.on.size) c.on.add(weekday(day));
                fromCustom(day);
              },
            ]),
            'On',
          ),
        );
    }
    if (rule) {
      const end = h('select', { label: 'Ends', key: 'ends' });
      for (const [v, t] of [
        ['never', 'Never'],
        ['on', 'On a day'],
        ['after', 'After a number of times'],
      ] as const)
        end.append(h('option', { text: t, attrs: { value: v } }));
      end.value = ends;
      end.addEventListener('change', () => {
        ends = end.value as typeof ends;
        if (ends === 'on' && !endDay) endDay = addMonths(day, 3);
        draw();
      });
      line.append(field('Ends', end));
      if (ends === 'on')
        line.append(
          field(
            'Last day',
            dateInput(endDay, 'Ends on', (v) => (endDay = v ?? endDay)),
          ),
        );
      if (ends === 'after') {
        const n = h('input', {
          label: 'Times',
          key: 'times',
          attrs: { type: 'number', min: '1', max: '999' },
        });
        n.value = String(count);
        n.addEventListener('change', () => {
          count = Math.min(999, Math.max(1, Math.round(Number(n.value)) || 1));
        });
        line.append(field('Times', n));
      }
    }
    return out;
  };
  const fromCustom = (day: string) => {
    if (!custom) return;
    const { freq, every, on } = custom;
    rule = [
      `FREQ=${freq}`,
      ...(every > 1 ? [`INTERVAL=${every}`] : []),
      ...(freq === 'WEEKLY'
        ? [
            `BYDAY=${[...on]
              .sort()
              .map((n) => CODES[n])
              .join(',')}`,
          ]
        : []),
      ...(freq === 'MONTHLY' ? [`BYMONTHDAY=${Number(day.slice(8))}`] : []),
    ].join(';');
  };

  const remindFields = (): Node => {
    const options: [number, string][] = d.time
      ? [...REMIND_TIMED]
      : [
          [0, `That morning, ${clock(o.morning, f)}`],
          [1440, 'The day before'],
          [10_080, 'A week before'],
        ];
    for (const n of d.remind) if (!options.some(([x]) => x === n)) options.push([n, remindText(n)]);
    return field(
      'Remind me',
      tags(
        options.map(([n, text]) => [
          text,
          d.remind.includes(n),
          () => {
            remindTouched = true;
            d.remind = d.remind.includes(n)
              ? d.remind.filter((x) => x !== n)
              : [...d.remind, n].slice(-5);
          },
        ]),
        'Remind me',
      ),
    );
  };

  const toggle = (label: string, help: string, on: boolean, set: (v: boolean) => void) => {
    const box = h('input', { attrs: { type: 'checkbox' } });
    box.checked = on;
    box.addEventListener('change', () => set(box.checked));
    return h(
      'label',
      { class: 'sw' },
      box,
      h('span', null, label, help ? h('div', { class: 'soft xs', text: help }) : null),
    );
  };

  function draw() {
    const focus = (root.activeElement as HTMLElement | null)?.dataset.key;
    title.placeholder =
      d.kind === 'note'
        ? 'Title (optional)'
        : d.kind === 'event'
          ? 'What is happening?'
          : 'What needs doing?';
    body.placeholder = d.kind === 'note' ? 'Write it down…' : 'Notes';
    const color = h('div', { class: 'colors', attrs: { role: 'group', 'aria-label': 'Color' } });
    for (const c of [null, ...COLORS])
      color.append(
        h(
          'button',
          {
            class: c ? '' : 'none',
            label: c ? cap(c) : 'No color',
            title: c ? cap(c) : 'No color',
            key: `color-${c}`,
            style: colorOf({ color: c }),
            attrs: { 'aria-pressed': String(d.color === c) },
            onclick: () => {
              d.color = c;
              draw();
            },
          },
          c && d.color === c ? icon('check', 13) : null,
        ),
      );
    // The form is rebuilt around the two fields people type in, which stay.
    const parts: (Node | null | false)[] = [
      !item &&
        segmented(
          'Kind',
          [
            ['task', 'To-do'],
            ['event', 'Event'],
            ['note', 'Note'],
          ] as const,
          d.kind,
          (k) => {
            d.kind = k;
            if (k === 'event' && !d.time) {
              d.day ??= today;
              d.time = offered = nextHour(d.day);
            } else if (k !== 'event' && d.time === offered) d.time = null;
            if (!remindTouched && d.day) d.remind = [d.time && k === 'event' ? 10 : 0];
            draw();
          },
        ),
      !!key &&
        field(
          `It repeats ${describeRule(item!.rrule).replace(/^E/, 'e')}. Change`,
          segmented(
            'Change',
            [
              ['all', 'All of them'],
              [
                'one',
                `Only ${dayText(key.slice(0, 10), { weekday: 'short', month: 'short', day: 'numeric' })}`,
              ],
            ] as const,
            only ? 'one' : 'all',
            (v) => {
              only = v === 'one';
              // One of them is on its own day; all of them start on the first one's.
              d.day = only ? key.slice(0, 10) : first.day;
              d.time = only ? key.slice(11) || null : first.time;
              draw();
            },
          ),
        ),
      d.kind !== 'note' && title,
      d.kind === 'note' && body,
      d.kind === 'note' && title,
      ...(d.kind === 'note' ? [] : whenFields()),
      ...(d.kind !== 'note' && d.day && !only ? repeatFields(d.day) : []),
      d.kind !== 'note' && !!d.day && remindFields(),
      field('Color', color),
      d.kind !== 'note' && body,
      toggle(
        'Share',
        d.kind === 'task'
          ? 'Everyone who signs in to this Colony sees it and can tick it off.'
          : 'Everyone who signs in to this Colony sees it.',
        d.shared,
        (v) => (d.shared = v),
      ),
      d.kind !== 'event' && toggle('Keep on top', '', d.pinned, (v) => (d.pinned = v)),
      err,
      // Enter saves.
      h('button', { attrs: { type: 'submit', hidden: true } }),
    ];
    title.classList.toggle('big', d.kind !== 'note');
    const typing = root.activeElement === title ? title : root.activeElement === body ? body : null;
    inner.replaceChildren(...parts.filter((x): x is Node => !!x));
    if (typing) typing.focus();
    else if (focus)
      [...inner.querySelectorAll<HTMLElement>('[data-key]')]
        .find((e) => e.dataset.key === focus)
        ?.focus();
  }

  let busy = false;
  const run = async (b: HTMLElement, action: string, params: Record<string, unknown>) => {
    if (busy) return;
    busy = true;
    err.textContent = '';
    b.setAttribute('loading', '');
    const problem = await host.quiet(action, params);
    busy = false;
    b.removeAttribute('loading');
    if (problem) err.textContent = problem;
    else m.close();
  };
  const save = () => {
    if (!d.title.trim() && !(d.kind === 'note' && d.body.trim())) {
      err.textContent = d.kind === 'note' ? 'Write something first.' : 'Give it a name.';
      (d.kind === 'note' ? body : title).focus();
      return;
    }
    if (rule && ends === 'on' && d.day && endDay < d.day) {
      err.textContent = 'It ends before it starts.';
      return;
    }
    const zone = host.home?.zone ?? 'UTC';
    const end =
      ends === 'on'
        ? `;${untilPart(endDay, d.time, zone)}`
        : ends === 'after'
          ? `;COUNT=${count}`
          : '';
    return run(saveButton, 'save', {
      kind: d.kind,
      title: d.title,
      body: d.body,
      day: d.day,
      time: d.time,
      minutes: d.minutes,
      days: d.days,
      rrule: rule && d.day && !only ? rule + end : null,
      remind: d.remind,
      color: d.color,
      pinned: d.pinned,
      shared: d.shared,
      ...(item ? { id: item.id } : {}),
      ...(only && key ? { only: key } : {}),
    });
  };
  const saveButton = button(item ? 'Save' : 'Add', 'primary', () => void save());
  if (item) {
    let sure = false;
    const del = button('Delete', 'ghost', () => {
      if (!sure) {
        sure = true;
        del.textContent = only
          ? 'Delete this one?'
          : item.rrule
            ? 'Delete all of them?'
            : 'Really delete?';
        del.setAttribute('variant', 'danger');
        return;
      }
      void run(del, 'remove', { id: item.id, ...(only && key ? { only: key } : {}) });
    });
    // Changing "all" or "only this one" asks again.
    inner.addEventListener('click', () => {
      if (!sure) return;
      sure = false;
      del.textContent = 'Delete';
      del.setAttribute('variant', 'ghost');
    });
    m.foot.append(del);
  }
  m.foot.append(h('span', { class: 'sp' }), button('Cancel', 'secondary', m.close), saveButton);
  draw();
  m.body.replaceChildren(rest);
  requestAnimationFrame(() => {
    if (!item) (d.kind === 'note' ? body : title).focus();
  });
}

const line = (name: Parameters<typeof icon>[0], text: string) =>
  h('div', { class: 'sw', style: { cursor: 'auto' } }, icon(name, 16), h('span', { text }));

/** Something of someone else's, or of Google: to look at. */
export function openLook(
  host: PlannerElement,
  root: ShadowRoot,
  e: Pick<Entry, 'title'> & Partial<Entry>,
  item?: FullItem,
  key?: string,
): void {
  const m = modal(root, e.title || 'Note', '420px');
  const day = e.day ?? item?.day;
  const lines: (Node | null)[] = [
    day
      ? line(
          'calendar',
          [
            longDay(day),
            e.endDay && e.endDay > day ? `to ${longDay(e.endDay)}` : '',
            e.time !== undefined
              ? when(e as Entry, host.format)
              : item?.time
                ? clock(item.time, host.format)
                : '',
          ]
            .filter(Boolean)
            .join(', '),
        )
      : null,
    item?.rrule ? line('repeat', item.repeats) : null,
    e.where ? line('place', e.where) : null,
    e.calendar ? line('calendar', `From your calendar “${e.calendar}”`) : null,
    item ? line('people', `Shared by ${item.by}`) : null,
    item?.body ? h('p', { text: item.body, style: { 'white-space': 'pre-wrap' } }) : null,
  ];
  m.body.append(h('div', { class: 'block' }, ...lines));
  if (e.source === 'google' && e.href)
    m.foot.append(
      h(
        'a',
        { class: 'xs', attrs: { href: e.href, target: '_blank', rel: 'noopener noreferrer' } },
        'Open in Google Calendar',
      ),
    );
  m.foot.append(h('span', { class: 'sp' }));
  if (item?.kind === 'task') {
    const b = button(item.done ? 'Not done' : 'Done', 'primary', () => {
      void host.act('done', { id: item.id, key: key ?? '', done: !item.done });
      m.close();
    });
    m.foot.append(b);
  }
  m.foot.append(button('Close', 'secondary', m.close));
}
