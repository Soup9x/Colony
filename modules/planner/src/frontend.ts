import type { FullItem } from './backend.ts';
import { openEditor, openLook, segmented } from './editor.ts';
import {
  dueList,
  entryRow,
  monthDays,
  monthGrid,
  noteCard,
  on,
  quickAdd,
  taskGroups,
  todayRing,
  type Opens,
} from './parts.ts';
import { columns } from './columns.ts';
import { addMonths } from './quick.ts';
import { openSettings } from './settings.ts';
import type { Entry, Kind } from './store.ts';
import { BASE, FORM } from './styles.ts';
import { addDays, dayNumber, minutesOf, timeOf, wallOf, weekday } from './time.ts';
import {
  clock,
  colorOf,
  dayName,
  dayText,
  h,
  icon,
  longDay,
  PlannerElement,
  redraw,
  weekStart,
  when,
  type Context,
} from './ui.ts';

const PAGE = '/m/planner/calendar';

/** What the page and the widgets have in common: opening things, and saying what's wrong. */
abstract class Base extends PlannerElement {
  protected readonly opens: Opens = {
    entry: (e) => {
      if (e.source === 'google') openLook(this, this.root, e);
      else void this.open(e.id, e.key, e);
    },
    item: (id, key) => void this.open(id, key),
    create: (kind, day, time) =>
      openEditor(this, this.root, { kind, day, time, morning: this.home?.morning ?? '09:00' }),
  };

  protected async open(id: string, key?: string, e?: Entry) {
    try {
      const item = await this.ctx!.load!<FullItem>({ view: 'item', id });
      if (item.mine && this.ctx?.runUserAction)
        openEditor(this, this.root, { item, key, morning: this.home?.morning ?? '09:00' });
      else openLook(this, this.root, e ?? { title: item.title }, item, key);
    } catch (err) {
      this.say((err as Error).message, true);
    }
  }

  /** What to show when there's nothing to show yet; null when there is. */
  protected blank(what: string): HTMLElement | null {
    if (this.ctx && !this.ctx.load)
      return h('div', { class: 'empty' }, icon('calendar', 28), `Sign in to see your ${what}.`);
    if (!this.home)
      return h('div', { class: 'empty' }, this.notice?.bad ? this.notice.text : 'Loading…');
    return null;
  }

  protected said(): HTMLElement | null {
    const n = this.notice;
    return (
      n &&
      h('div', { class: `notice${n.bad ? ' bad' : ''}`, text: n.text, attrs: { role: 'status' } })
    );
  }
  /** Google's troubles, in one line that leads to where they're mended. */
  protected trouble(go: () => void): HTMLElement | null {
    const g = this.home?.google;
    const text =
      g?.state === 'expired'
        ? 'Google signed you out. Connect again to keep syncing.'
        : (g?.problem ?? this.range?.problem);
    return text
      ? h('button', {
          class: 'notice bad',
          key: 'trouble',
          style: { display: 'block', width: '100%' },
          onclick: go,
          text,
        })
      : null;
  }
  protected css(css: string) {
    const s = document.createElement('style');
    s.textContent = BASE + FORM + css;
    this.root.append(s);
  }
}

// ---- widgets ---------------------------------------------------------------------------------

abstract class Widget extends Base {
  protected readonly box = h('div', { class: 'w pad' });
  protected opts: Record<string, unknown> = {};
  #size: ResizeObserver | null = null;
  protected w = 0;
  protected hgt = 0;

  constructor(css = '') {
    super();
    this.css(
      `:host { height: 100%; }
      .pad { padding: var(--colony-space-3) var(--colony-space-4); }
      .w { height: 100%; display: flex; flex-direction: column; gap: var(--colony-space-2); min-height: 0; }
      .head { display: flex; align-items: center; gap: var(--colony-space-2); flex: none; }
      .head .t { flex: 1; min-width: 0; font-weight: var(--colony-weight-bold); font-size: var(--colony-text-md); }
      .scroll { flex: 1; margin-inline: calc(-1 * var(--colony-space-2)); }
      .due { padding-bottom: var(--colony-space-1); }
      ${css}`,
    );
    this.root.append(this.box);
  }
  override connectedCallback() {
    super.connectedCallback();
    this.#size = new ResizeObserver(([e]) => {
      const { width, height } = e!.contentRect;
      if (Math.abs(width - this.w) < 2 && Math.abs(height - this.hgt) < 2) return;
      this.w = width;
      this.hgt = height;
      this.draw();
    });
    this.#size.observe(this);
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#size?.disconnect();
  }
  set context(v: Context | null) {
    this.setContext(v);
  }
  set options(v: Record<string, unknown> | null) {
    this.opts = v ?? {};
    if (this.home) void this.reload();
  }
  protected toPage(query = '') {
    this.ctx?.navigate?.(PAGE + query);
  }
  protected plus(kind: Kind, day?: string) {
    return (
      this.ctx?.runUserAction &&
      h(
        'button',
        {
          class: 'ib',
          label: 'Add',
          title: 'Add',
          key: 'plus',
          onclick: () => this.opens.create(kind, day),
        },
        icon('plus', 18),
      )
    );
  }
  protected due() {
    if (!this.home?.due.length) return null;
    return h('div', { class: 'due' }, ...dueList(this, this.home, this.opens).slice(0, 3));
  }
}

class Agenda extends Widget {
  constructor() {
    super(`
      .date { display: flex; align-items: center; gap: var(--colony-space-3); flex: 1; min-width: 0; border-radius: var(--colony-radius); }
      .big { font-family: var(--colony-font-display, inherit); font-size: 40px; line-height: 1; font-weight: var(--colony-weight-bold); letter-spacing: -0.03em;
        color: var(--colony-color-accent-text); font-variant-numeric: tabular-nums; }
      .date b { display: block; font-size: var(--colony-text-md); line-height: 1.25; }
      .day { position: sticky; top: 0; z-index: 1; padding: var(--colony-space-2); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold); color: var(--soft);
        background: var(--colony-color-surface); display: flex; gap: var(--colony-space-2); }
      .day.is-today { color: var(--colony-color-accent-text); }
      .free { padding: 2px var(--colony-space-2) var(--colony-space-2); }`);
  }
  protected days() {
    const n = Math.min(60, Math.max(1, Number(this.opts.days) || 14));
    return { from: this.today, to: addDays(this.today, n - 1) };
  }
  protected draw() {
    const { home, range, today } = this;
    const minute = Math.floor(Date.now() / 60_000);
    redraw(
      this.box,
      [home, range, today, minute, this.notice, !!this.ctx?.load, this.format?.prefs],
      () => {
        const blank = this.blank('calendar');
        if (blank) return [blank];
        const entries = range?.entries ?? [];
        const now = on(entries, today).filter(
          (e) => !e.done && (e.kind === 'task' || e.end > Date.now()),
        );
        const { from, to } = this.days();
        const list: HTMLElement[] = [];
        for (let d = from; d <= to; d = addDays(d, 1)) {
          // What started earlier and goes on is only repeated for today.
          const of = on(entries, d).filter((e) => d === today || e.day === d);
          if (!of.length && d !== today) continue;
          const name = dayName(d, today);
          list.push(
            h(
              'div',
              { class: `day${d === today ? ' is-today' : ''}` },
              name,
              dayNumber(d) - dayNumber(today) < 7
                ? h('span', {
                    class: 'soft',
                    text: dayText(d, { month: 'short', day: 'numeric' }),
                    style: { 'font-weight': 'normal' },
                  })
                : null,
            ),
            ...(of.length
              ? of.map((e) => entryRow(this, e, d, this.opens))
              : [
                  h('div', {
                    class: 'soft free',
                    text: range ? 'Nothing planned. Enjoy it.' : 'Loading…',
                  }),
                ]),
          );
        }
        if (range && list.length === 2 && !on(entries, today).length)
          list.push(
            h('div', {
              class: 'soft free',
              text: `Nothing until ${dayText(to, { month: 'long', day: 'numeric' })} either.`,
            }),
          );
        return [
          h(
            'div',
            { class: 'head' },
            h(
              'button',
              {
                class: 'date',
                key: 'date',
                label: `${longDay(today)}. Open the calendar`,
                onclick: () => this.toPage(),
              },
              h('span', { class: 'big', text: String(Number(today.slice(8))) }),
              h(
                'span',
                { class: 'clip' },
                h('b', { class: 'clip', text: dayText(today, { weekday: 'long' }) }),
                h('span', {
                  class: 'soft',
                  text: `${dayText(today, { month: 'long' })}${now.length ? ` · ${now.length} to go` : ''}`,
                }),
              ),
            ),
            this.plus('event'),
          ),
          this.said(),
          this.due(),
          this.trouble(() => this.toPage('?settings=1')),
          h('div', { class: 'scroll' }, ...list),
        ];
      },
    );
  }
}

class Month extends Widget {
  #month = '';
  #day: string | null = null;
  constructor() {
    super(
      `.month { flex: 1; } .scroll .entry { padding-block: 5px; } .below { flex: 0 1 38%; border-top: 1px solid var(--line); padding-top: var(--colony-space-2); }`,
    );
  }
  get #shown() {
    return this.#month || this.today.slice(0, 7);
  }
  protected days() {
    const d = monthDays(this.#shown, weekStart(this.format));
    return { from: d[0]!, to: d.at(-1)! };
  }
  #go(n: number) {
    const m = n ? addMonths(`${this.#shown}-01`, n).slice(0, 7) : '';
    this.#month = m === this.today.slice(0, 7) ? '' : m;
    this.#day = null;
    this.range = null;
    this.draw();
    void this.reload();
  }
  protected draw() {
    const { home, range, today } = this;
    // Small ones show dots, and the day you pick below them.
    const small = this.w < 460;
    const below = small && this.hgt > 380;
    const rows = (dayNumber(this.days().to) - dayNumber(this.days().from) + 1) / 7;
    const room = small ? 0 : Math.max(23, Math.floor((this.hgt - 92) / rows) - 31);
    const day = this.#day ?? (below ? today : null);
    const minute = Math.floor(Date.now() / 60_000);
    redraw(
      this.box,
      [
        home,
        range,
        this.#shown,
        day,
        room,
        below,
        minute,
        this.notice,
        !!this.ctx?.load,
        this.format?.prefs,
      ],
      () => {
        const blank = this.blank('calendar');
        if (blank) return [blank];
        const entries = range?.entries ?? [];
        const ofDay = (d: string) => {
          const list = on(entries, d);
          return h(
            'div',
            { class: `scroll${below ? ' below' : ''}` },
            ...(list.length
              ? list.map((e) => entryRow(this, e, d, this.opens))
              : [
                  h('div', {
                    class: 'soft',
                    text: 'Nothing planned.',
                    style: { padding: 'var(--colony-space-2)' },
                  }),
                ]),
          );
        };
        if (day && !below)
          return [
            h(
              'div',
              { class: 'head' },
              h(
                'button',
                {
                  class: 'ib',
                  label: 'Back to the month',
                  key: 'back',
                  onclick: () => ((this.#day = null), this.draw()),
                },
                icon('left', 18),
              ),
              h('div', { class: 't clip', text: longDay(day) }),
              this.plus('event', day),
            ),
            this.said(),
            ofDay(day),
          ];
        return [
          h(
            'div',
            { class: 'head' },
            h(
              'button',
              {
                class: 't clip',
                key: 'title',
                title: 'Open the calendar',
                onclick: () => this.toPage(),
              },
              dayText(`${this.#shown}-01`, { month: 'long', year: 'numeric' }),
            ),
            this.#month
              ? h('button', {
                  class: 'mini',
                  text: 'Today',
                  key: 'today',
                  onclick: () => this.#go(0),
                })
              : null,
            h(
              'button',
              { class: 'ib', label: 'Previous month', key: 'prev', onclick: () => this.#go(-1) },
              icon('left', 18),
            ),
            h(
              'button',
              { class: 'ib', label: 'Next month', key: 'next', onclick: () => this.#go(1) },
              icon('right', 18),
            ),
            this.plus('event', day ?? undefined),
          ),
          this.said(),
          this.trouble(() => this.toPage('?settings=1')),
          h(
            'div',
            { class: 'month' },
            ...monthGrid(
              this,
              {
                month: this.#shown,
                start: weekStart(this.format),
                entries,
                picked: below ? day : null,
                room,
                pick: (d) => {
                  this.#day = d;
                  this.draw();
                },
              },
              this.opens,
            ),
          ),
          below && day ? ofDay(day) : null,
        ];
      },
    );
  }
}

class Todos extends Widget {
  readonly #add = quickAdd(this, 'task', () => this.home);
  constructor() {
    super(
      `.sum { display: flex; align-items: center; gap: var(--colony-space-3); flex: 1; min-width: 0; } .sum b { display: block; font-size: var(--colony-text-md); line-height: 1.25; }`,
    );
    const list = h('div', { class: 'w' });
    this.box.append(this.#top, this.#add.form, this.#add.read, list);
    this.#list = list;
  }
  readonly #top = h('div', { style: { display: 'contents' } });
  readonly #list: HTMLElement;
  protected days() {
    return null;
  }
  protected draw() {
    const { home, today } = this;
    const minute = Math.floor(Date.now() / 60_000);
    const can = !!this.ctx?.runUserAction && !!home;
    this.#add.form.hidden = !can;
    const show = this.opts.show ?? 'all';
    const tasks = (home?.tasks ?? []).filter((t) => show !== 'shared' || t.shared);
    const common = [home, minute, today, this.notice, !!this.ctx?.load, this.format?.prefs, show];
    redraw(this.#top, [...common, this.hgt > 210], () => {
      if (!home) return [];
      const r = todayRing({ ...home, tasks }, today);
      return [
        this.hgt > 210
          ? h(
              'div',
              { class: 'head' },
              h(
                'button',
                {
                  class: 'sum',
                  key: 'sum',
                  title: 'Open the calendar',
                  onclick: () => this.toPage(),
                },
                r.svg,
                h(
                  'span',
                  { class: 'clip' },
                  h('b', {
                    class: 'clip',
                    text: r.left
                      ? `${r.left} left today`
                      : r.done
                        ? 'All done today'
                        : 'Nothing due today',
                  }),
                  h('span', {
                    class: 'soft xs',
                    text: r.done
                      ? `${r.done} done`
                      : show === 'shared'
                        ? 'Shared to-dos'
                        : 'Your to-dos',
                  }),
                ),
              ),
            )
          : null,
        this.said(),
        this.due(),
      ];
    });
    redraw(this.#list, common, () => {
      const blank = this.blank('to-dos');
      if (blank) return [blank];
      const groups = taskGroups(
        this,
        tasks,
        this.opens,
        show === 'today' ? ['late', 'today'] : undefined,
      );
      return [
        groups.length
          ? h('div', { class: 'scroll' }, ...groups)
          : h(
              'div',
              { class: 'empty' },
              icon('check', 28),
              show === 'today' ? 'Nothing left for today.' : 'Nothing to do. Add something above.',
            ),
      ];
    });
  }
}

class Notes extends Widget {
  readonly #add = quickAdd(this, 'note', () => this.home);
  readonly #list = h('div', { class: 'w' });
  constructor() {
    super('.scroll { margin: 0; padding-top: 2px; } .notes { columns: 170px; }');
    this.box.append(this.#add.form, this.#list);
  }
  protected days() {
    return null;
  }
  protected draw() {
    this.#add.form.hidden = !this.ctx?.runUserAction || !this.home;
    redraw(
      this.#list,
      [
        this.home?.notes,
        !!this.home,
        this.notice,
        !!this.ctx?.load,
        Math.floor(Date.now() / 60_000),
      ],
      () => {
        const blank = this.blank('notes');
        if (blank) return [blank];
        const notes = this.home!.notes;
        return [
          this.said(),
          notes.length
            ? h(
                'div',
                { class: 'scroll' },
                h('div', { class: 'notes' }, ...notes.map((n) => noteCard(this, n, this.opens))),
              )
            : h('div', { class: 'empty' }, icon('note', 28), 'Notes you write show up here.'),
        ];
      },
    );
  }
}

// ---- the page --------------------------------------------------------------------------------

type View = 'month' | 'week' | 'agenda';
const HOUR = 46;

class Page extends Base {
  #view: View = 'month';
  #day = '';
  #w = 0;
  #size: ResizeObserver | null = null;
  #first = true;
  #scrolled = false;
  readonly #top = h('div', { class: 'top' });
  readonly #cal = h('section', { class: 'panel cal', label: 'Calendar' });
  readonly #due = h('div', { class: 'due' });
  readonly #picked = h('section', { class: 'panel', label: 'The day' });
  readonly #tasks = h('div', null);
  readonly #sum = h('div', { style: { display: 'contents' } });
  readonly #notes = h('div', null);
  readonly #add = quickAdd(this, 'task', () => this.home);
  readonly #note = quickAdd(this, 'note', () => this.home);
  readonly #grid: HTMLElement;

  constructor() {
    super();
    this.css(`
      .page { display: flex; flex-direction: column; gap: var(--colony-space-4); }
      .top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2) var(--colony-space-3); }
      .top h2 { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); letter-spacing: -0.02em; line-height: 1.15; }
      .top .sp { flex: 1; }
      .top .nav { display: flex; align-items: center; }
      .cols { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--colony-space-4); align-items: start; }
      .left { display: flex; flex-direction: column; gap: var(--colony-space-4); min-width: 0; }
      .side { display: flex; flex-direction: column; gap: var(--colony-space-4); min-width: 0; }
      .panel { background: var(--colony-color-surface); border: var(--colony-card-border); border-radius: var(--colony-radius-lg); padding: var(--colony-space-4); box-shadow: var(--colony-shadow); min-width: 0; }
      .panel > .h { display: flex; align-items: center; gap: var(--colony-space-3); margin-bottom: var(--colony-space-3); }
      .panel h3 { font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); line-height: 1.25; }
      .panel .h .g { flex: 1; min-width: 0; }
      .side .panel .rows { margin-inline: calc(-1 * var(--colony-space-2)); }
      .stack { display: flex; flex-direction: column; gap: var(--colony-space-2); }
      .cal { padding: var(--colony-space-3); }
      .cal .month { grid-auto-rows: 120px; }
      .cal .month .chip { font-size: 12px; height: 20px; }
      .cal .cell + .cell { border-left: 1px solid var(--line); }
      .cal .month > .cell:nth-child(7n + 1) { border-left: 0; }
      .agenda-day { display: grid; grid-template-columns: 108px minmax(0, 1fr); gap: var(--colony-space-3); padding: var(--colony-space-3) var(--colony-space-2); border-top: 1px solid var(--line); }
      .agenda-day:first-child { border-top: 0; }
      .agenda-day .d b { display: block; font-size: var(--colony-text-xl); line-height: 1.1; font-variant-numeric: tabular-nums; }
      .agenda-day.today .d b { color: var(--colony-color-accent-text); }
      .week .days, .week .allday { display: grid; grid-template-columns: 52px repeat(var(--n), minmax(0, 1fr)); }
      .week .dh { text-align: center; padding-bottom: var(--colony-space-2); border-radius: var(--colony-radius); }
      .week .dh:hover { background: var(--hover); }
      .week .dh b { display: grid; place-items: center; width: 34px; height: 34px; margin: 2px auto 0; border-radius: 50%; font-size: var(--colony-text-lg); font-variant-numeric: tabular-nums; }
      .week .dh.today b { background: var(--colony-color-accent); color: var(--colony-color-accent-contrast); }
      .week .allday { border-bottom: 1px solid var(--line); padding-bottom: 4px; min-height: 8px; }
      .week .allday > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .week .hours { position: relative; display: grid; grid-template-columns: 52px repeat(var(--n), minmax(0, 1fr)); height: ${24 * HOUR}px; }
      .week .scroll { height: min(660px, 68vh); }
      .week .hl { position: absolute; right: 8px; font-size: 11px; color: var(--soft); transform: translateY(-50%); white-space: nowrap; }
      .week .col { position: relative; border-left: 1px solid var(--line); cursor: cell;
        background: repeating-linear-gradient(to bottom, var(--line) 0 1px, transparent 1px ${HOUR}px); }
      .week .col.today { background-color: color-mix(in srgb, var(--colony-color-accent) 6%, transparent); }
      .ev { position: absolute; overflow: hidden; display: flex; flex-direction: column; padding: 2px 6px; border-radius: 6px; font-size: 12px; line-height: 1.25; cursor: pointer;
        background: color-mix(in srgb, var(--c) 28%, var(--colony-color-surface)); border-left: 3px solid var(--c); box-shadow: 0 0 0 1px var(--colony-color-surface); }
      .ev:hover { background: color-mix(in srgb, var(--c) 40%, var(--colony-color-surface)); z-index: 2; }
      .ev b { display: block; flex: none; max-height: 2.6em; font-weight: var(--colony-weight-medium); overflow: hidden; text-overflow: ellipsis; }
      .ev.done b { text-decoration: line-through; opacity: 0.7; }
      .ev.over { opacity: 0.62; }
      .nowline { position: absolute; left: 0; right: 0; height: 2px; background: var(--colony-color-down); z-index: 3; pointer-events: none; }
      .nowline::before { content: ''; position: absolute; left: -4px; top: -3px; width: 8px; height: 8px; border-radius: 50%; background: inherit; }
      .hintbox { background: var(--hover); color: var(--soft); }
      .hint { font-size: var(--colony-text-xs); }
      .notes-head { max-width: 420px; flex: 1 1 240px; }
      .narrow .cols { grid-template-columns: minmax(0, 1fr); }
      .narrow .left { display: contents; } .narrow .notes-panel { order: 2; }
      .narrow .cal .month { grid-auto-rows: 92px; }
      .phone .cal .month { grid-auto-rows: 46px; }
      .phone .top h2 { font-size: var(--colony-text-lg); white-space: nowrap; }
      .phone .top .sp { display: none; }
      .phone .top .seg { order: 9; flex: 1; } .phone .top .seg button { flex: 1; }
      .phone .top h2 { flex: 1; }
      .phone .agenda-day { grid-template-columns: 74px minmax(0, 1fr); }
    `);
    this.#grid = h(
      'div',
      { class: 'page' },
      this.#top,
      h(
        'div',
        { class: 'cols' },
        h('div', { class: 'left' }, this.#cal, this.#notesPanel()),
        h(
          'div',
          { class: 'side' },
          this.#due,
          this.#picked,
          h(
            'section',
            { class: 'panel stack', label: 'To-dos' },
            this.#sum,
            this.#add.form,
            this.#add.read,
            this.#tasks,
          ),
        ),
      ),
    );
    this.root.append(this.#grid);
    try {
      const v = localStorage.getItem('colony-planner-view');
      if (v === 'month' || v === 'week' || v === 'agenda') this.#view = v;
    } catch {
      // Without storage it's the month each time.
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#size = new ResizeObserver(([e]) => {
      const w = e!.contentRect.width;
      if (Math.abs(w - this.#w) < 2) return;
      const n = this.#columns;
      this.#w = w;
      this.#grid.classList.toggle('narrow', w < 860);
      this.#grid.classList.toggle('phone', w < 560);
      if (n !== this.#columns && this.#view === 'week') void this.reload();
      this.draw();
    });
    this.#size.observe(this);
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#size?.disconnect();
  }

  set context(v: Context | null) {
    this.setContext(v);
    if (v) this.#arrive();
  }

  /** What the address asks for: back from Google, a search result, or the settings. */
  #arrive() {
    const q = new URLSearchParams(window.location.search);
    const item = q.get('item');
    if (!this.#first && !item) return;
    this.#first = false;
    const code = q.get('code');
    const state = q.get('state');
    const refused = q.get('error');
    if (![item, code, refused, q.get('settings')].some(Boolean)) return;
    // Not again on a reload, and the code belongs in nobody's history.
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (item) void this.open(item);
    else if (code && state)
      void this.act('finish', { code, state }).then((r) => {
        if (!r) return;
        this.say(r.message ?? 'Connected.');
        openSettings(this, this.root);
      });
    else if (refused)
      this.say(
        refused === 'access_denied'
          ? 'Google Calendar was not connected.'
          : `Google said: ${refused.slice(0, 80)}`,
        true,
      );
    else openSettings(this, this.root);
  }

  #notesPanel() {
    return h(
      'section',
      { class: 'panel notes-panel', label: 'Notes' },
      h(
        'div',
        { class: 'h', style: { 'flex-wrap': 'wrap' } },
        h('h3', { text: 'Notes', style: { flex: '1' } }),
        h('div', { class: 'notes-head' }, this.#note.form),
      ),
      this.#notes,
    );
  }

  /** The height a day of the month has for things; 0 for dots. */
  get #room() {
    return this.#w < 560 ? 0 : this.#w < 860 ? 60 : 88;
  }
  get #at() {
    return this.#day || this.today;
  }
  get #columns() {
    return this.#w && this.#w < 560 ? 3 : 7;
  }
  protected days() {
    const day = this.#at;
    if (this.#view === 'month') {
      const d = monthDays(day.slice(0, 7), weekStart(this.format));
      return { from: d[0]!, to: d.at(-1)! };
    }
    if (this.#view === 'agenda') return { from: day, to: addDays(day, 41) };
    const n = this.#columns;
    const from = n === 7 ? addDays(day, -((weekday(day) - weekStart(this.format) + 7) % 7)) : day;
    return { from, to: addDays(from, n - 1) };
  }

  #go(day: string, view = this.#view) {
    const before = JSON.stringify(this.days());
    this.#day = day === this.today ? '' : day;
    if (view !== this.#view) {
      this.#view = view;
      this.#scrolled = false;
      try {
        localStorage.setItem('colony-planner-view', view);
      } catch {
        // It's only remembered.
      }
    }
    if (JSON.stringify(this.days()) !== before) void this.reload();
    this.draw();
  }
  #step(n: number) {
    const d = this.#at;
    this.#go(
      this.#view === 'month'
        ? addMonths(d, n)
        : addDays(d, n * (this.#view === 'week' ? this.#columns : 14)),
    );
  }

  protected draw() {
    const { home, range, today } = this;
    const f = this.format?.prefs;
    const day = this.#at;
    if (!this.#w) return;
    const { from, to } = this.days();
    const minute = Math.floor(Date.now() / 60_000);
    const can = !!this.ctx?.runUserAction;
    this.#add.form.hidden = this.#note.form.hidden = !can || !home;

    redraw(
      this.#top,
      [day, this.#view, from, to, today, this.notice, home?.google, range?.problem, can],
      () => {
        const same = from.slice(0, 7) === to.slice(0, 7);
        const title =
          this.#view === 'agenda'
            ? day === today
              ? 'Coming up'
              : `From ${dayText(day, { month: 'long', day: 'numeric' })}`
            : this.#view === 'month' || same
              ? dayText(day, { month: 'long', year: 'numeric' })
              : `${dayText(from, { month: 'short' })} – ${dayText(to, { month: 'short', year: 'numeric' })}`;
        return [
          h('h2', { text: title, attrs: { 'aria-live': 'polite' } }),
          h(
            'div',
            { class: 'nav' },
            h(
              'button',
              { class: 'ib', label: 'Earlier', key: 'prev', onclick: () => this.#step(-1) },
              icon('left', 20),
            ),
            h('button', {
              class: 'mini',
              text: 'Today',
              key: 'today',
              onclick: () => this.#go(today),
            }),
            h(
              'button',
              { class: 'ib', label: 'Later', key: 'next', onclick: () => this.#step(1) },
              icon('right', 20),
            ),
          ),
          h('span', { class: 'sp' }),
          this.#seg(),
          h(
            'button',
            {
              class: 'ib',
              label: 'Calendar settings',
              title: 'Settings',
              key: 'settings',
              onclick: () => openSettings(this, this.root),
            },
            icon('gear', 20),
          ),
          can ? this.#new() : null,
          ...[this.said(), this.trouble(() => openSettings(this, this.root))].map((x) => {
            if (x) x.style.flex = '1 1 100%';
            return x;
          }),
        ];
      },
    );

    const cal = [range, from, to, day, today, this.#view, this.#room, minute, !!home, f];
    const scroll = this.#cal.querySelector('.scroll')?.scrollTop;
    redraw(this.#cal, cal, () => {
      const blank = this.blank('calendar');
      if (blank) return [blank];
      return this.#view === 'month'
        ? [this.#month()]
        : this.#view === 'week'
          ? [this.#week(from, minute)]
          : this.#agenda(from, to);
    });
    const hours = this.#cal.querySelector('.scroll');
    if (hours && this.#view === 'week') {
      if (scroll !== undefined && this.#scrolled) hours.scrollTop = scroll;
      else hours.scrollTop = 7 * HOUR - 12;
      this.#scrolled = true;
    }

    redraw(this.#due, [home?.due, minute, f, home?.silent], () =>
      home
        ? [
            ...dueList(this, home, this.opens),
            home.silent
              ? h(
                  'button',
                  {
                    class: 'notice hintbox',
                    key: 'silent',
                    onclick: () => openSettings(this, this.root),
                  },
                  'Your last reminder only showed up here: none of the notification channels is yours yet. See the settings.',
                )
              : null,
          ]
        : [],
    );
    this.#due.hidden = !this.#due.childElementCount;

    this.#picked.hidden = this.#view !== 'month' || !home;
    redraw(this.#picked, [range, day, today, minute, f, can], () => {
      const list = on(range?.entries ?? [], day);
      const name = dayName(day, today);
      return [
        h(
          'div',
          { class: 'h' },
          h(
            'div',
            { class: 'g' },
            h('h3', { text: dayText(day, { weekday: 'long' }) }),
            h('div', {
              class: 'soft xs',
              text: `${dayText(day, { month: 'long', day: 'numeric' })}${/^(To|Yes)/.test(name) ? ` · ${name}` : ''}`,
            }),
          ),
          can
            ? h(
                'button',
                {
                  class: 'ib',
                  label: `Add on ${longDay(day)}`,
                  key: 'add-day',
                  onclick: () => this.opens.create('event', day),
                },
                icon('plus', 18),
              )
            : null,
        ),
        h(
          'div',
          { class: 'rows' },
          ...(list.length
            ? list.map((e) => entryRow(this, e, day, this.opens))
            : [
                h('div', {
                  class: 'soft',
                  text: range ? 'Nothing planned.' : 'Loading…',
                  style: { padding: '0 var(--colony-space-2)' },
                }),
              ]),
        ),
      ];
    });

    redraw(this.#sum, [home?.tasks, today, minute], () => {
      if (!home) return [h('h3', { text: 'To-dos' })];
      const r = todayRing(home, today);
      return [
        h(
          'div',
          {
            class: 'h',
            style: { display: 'flex', 'align-items': 'center', gap: 'var(--colony-space-3)' },
          },
          r.svg,
          h(
            'div',
            { class: 'g' },
            h('h3', { text: 'To-dos' }),
            h('div', {
              class: 'soft xs',
              text: r.left
                ? `${r.left} left today${r.done ? `, ${r.done} done` : ''}`
                : r.done
                  ? 'All done today'
                  : 'Nothing due today',
            }),
          ),
        ),
      ];
    });
    redraw(this.#tasks, [home?.tasks, today, minute, f], () => {
      const groups = taskGroups(this, home?.tasks ?? [], this.opens);
      return groups.length
        ? [h('div', { class: 'rows' }, ...groups)]
        : [
            h('p', {
              class: 'soft hint',
              text: home
                ? 'Try “call the dentist tomorrow at 3pm”, “water the plants every 3 days” or “remind me in 20 minutes to check the oven”.'
                : 'Loading…',
            }),
          ];
    });
    redraw(this.#notes, [home?.notes, minute], () =>
      home?.notes.length
        ? [h('div', { class: 'notes' }, ...home.notes.map((n) => noteCard(this, n, this.opens)))]
        : [h('p', { class: 'soft', text: home ? 'Notes you write show up here.' : 'Loading…' })],
    );
  }

  #seg() {
    return h(
      'div',
      { class: 'form', style: { display: 'contents' } },
      segmented(
        'View',
        [
          ['month', 'Month'],
          ['week', 'Week'],
          ['agenda', 'Agenda'],
        ] as const,
        this.#view,
        (v) => this.#go(this.#at, v),
      ),
    );
  }
  #new() {
    const b = h('colony-button', { attrs: { variant: 'primary', size: 'sm' }, text: 'New' });
    b.addEventListener('click', () => this.opens.create('event', this.#at));
    return b;
  }

  #month() {
    return h(
      'div',
      { class: 'month' },
      ...monthGrid(
        this,
        {
          month: this.#at.slice(0, 7),
          start: weekStart(this.format),
          entries: this.range?.entries ?? [],
          picked: this.#at,
          room: this.#room,
          pick: (d) => this.#go(d),
          add: this.ctx?.runUserAction && ((d) => this.opens.create('event', d)),
        },
        this.opens,
      ),
    );
  }

  #agenda(from: string, to: string) {
    const { today } = this;
    const entries = this.range?.entries ?? [];
    const out: HTMLElement[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const list = on(entries, d).filter((e) => d === from || e.day === d);
      if (!list.length && d !== from) continue;
      out.push(
        h(
          'div',
          { class: `agenda-day${d === today ? ' today' : ''}` },
          h(
            'div',
            { class: 'd' },
            h('b', { text: String(Number(d.slice(8))) }),
            h('span', {
              class: 'soft xs',
              text: `${dayText(d, { month: 'short' })}, ${dayName(d, today).split(',')[0]}`,
            }),
          ),
          h(
            'div',
            null,
            ...(list.length
              ? list.map((e) => entryRow(this, e, d, this.opens))
              : [
                  h('div', {
                    class: 'soft',
                    text: this.range ? 'Nothing planned.' : 'Loading…',
                    style: { padding: '6px var(--colony-space-2)' },
                  }),
                ]),
          ),
        ),
      );
    }
    return out;
  }

  #week(from: string, minute: number) {
    const { today, format } = this;
    const n = this.#columns;
    const zone = this.home!.zone;
    const days = Array.from({ length: n }, (_, i) => addDays(from, i));
    const entries = this.range?.entries ?? [];
    const now = wallOf(minute * 60_000, zone);
    /** Timed and at most a day long goes on the hours; the rest on top. */
    const top = (e: Entry) => !e.time || e.end - e.start >= 86_400_000;
    const head = h(
      'div',
      { class: 'days' },
      h('span'),
      ...days.map((d) =>
        h(
          'button',
          {
            class: `dh${d === today ? ' today' : ''}`,
            key: `w-${d}`,
            label: longDay(d),
            onclick: () => this.#go(d, 'month'),
          },
          h('span', { class: 'soft xs', text: dayText(d, { weekday: 'short' }) }),
          h('b', { text: String(Number(d.slice(8))) }),
        ),
      ),
    );
    const all = h(
      'div',
      { class: 'allday' },
      h('span'),
      ...days.map((d, i) =>
        h(
          'div',
          null,
          ...on(entries, d)
            .filter(top)
            .map((e) =>
              h(
                'button',
                {
                  class: `chip${e.kind === 'task' ? ` todo${e.done ? ' done' : ''}${e.color ? '' : ' plain'}` : ''}${e.day < d ? ' from' : ''}${e.endDay > d ? ' to' : ''}`,
                  style: colorOf(e),
                  title: e.title,
                  key: `a-${e.id}-${d}`,
                  onclick: () => this.opens.entry(e),
                },
                h('span', { text: e.day < d && i ? '\u00a0' : e.title }),
              ),
            ),
        ),
      ),
    );
    const hours = h('div', { class: 'hours' });
    const labels = h('div', { style: { position: 'relative' } });
    for (let i = 1; i < 24; i++)
      labels.append(
        h('span', {
          class: 'hl',
          text: clock(timeOf(i * 60), format),
          style: { top: `${i * HOUR}px` },
        }),
      );
    hours.append(labels);
    for (const d of days) {
      const col = h('div', { class: `col${d === today ? ' today' : ''}` });
      if (this.ctx?.runUserAction)
        col.addEventListener('click', (ev) => {
          if (ev.target !== col) return;
          const half = Math.floor(ev.offsetY / (HOUR / 2));
          this.opens.create('event', d, timeOf(Math.min(47, Math.max(0, half)) * 30));
        });
      const list = on(entries, d).filter((e) => !top(e));
      const spots = list.map((e) => {
        const start = e.day < d ? 0 : minutesOf(e.time!);
        const end = e.endDay > d ? 1440 : e.endTime ? minutesOf(e.endTime) : start;
        return { start, end: Math.min(1440, Math.max(end, start + 26)) };
      });
      const where = columns(spots);
      list.forEach((e, i) => {
        const { start, end } = spots[i]!;
        const { col: c, of } = where[i]!;
        const tall = end - start >= 45;
        col.append(
          h(
            'button',
            {
              class: `ev${e.done ? ' done' : ''}${e.kind === 'task' && !e.color ? ' plain' : ''}${Math.max(e.end, e.start) < Date.now() ? ' over' : ''}`,
              title: `${e.title}\n${when(e, format)}`,
              key: `v-${e.id}-${e.key}-${d}`,
              style: {
                ...colorOf(e),
                top: `${(start / 60) * HOUR}px`,
                height: `${((end - start) / 60) * HOUR - 1}px`,
                left: `calc(${(c / of) * 100}% + 1px)`,
                width: `calc(${100 / of}% - 3px)`,
              },
              onclick: () => this.opens.entry(e),
            },
            h('b', { text: e.title, style: tall ? {} : { 'white-space': 'nowrap' } }),
            tall
              ? h('span', { class: 'soft', text: when(e, format), style: { 'font-size': '11px' } })
              : null,
          ),
        );
      });
      if (d === now.day)
        col.append(
          h('div', { class: 'nowline', style: { top: `${(minutesOf(now.time) / 60) * HOUR}px` } }),
        );
      hours.append(col);
    }
    return h(
      'div',
      { class: 'week', style: { '--n': String(n) } },
      head,
      all,
      h('div', { class: 'scroll' }, hours),
    );
  }
}

export function register() {
  customElements.define('colony-planner-agenda', Agenda);
  customElements.define('colony-planner-month', Month);
  customElements.define('colony-planner-todos', Todos);
  customElements.define('colony-planner-notes', Notes);
  customElements.define('colony-planner-page', Page);
}
