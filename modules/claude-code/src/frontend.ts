import type { ActionRunResult, ElementContext, PageElementContext } from '@colony/sdk';
import type { AgentRow, AgentsData, LimitsData, SetupData, UsageData } from './backend.ts';
import { envLines, isPrivate, originOf, request, settingsText, type Target } from './setup.ts';

/**
 * Claude Code in the browser: the agents as cards, tokens per day, the plan's limits, and the
 * page where computers are connected. Drawn with design-system tokens; text goes in through
 * textContent. The shell draws the error and stale states around the widgets.
 */

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(
    ...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false),
  );
  return e;
}

function icon(name: string, size = 16) {
  const i = document.createElement('colony-icon');
  i.setAttribute('name', name);
  i.setAttribute('size', String(size));
  return i;
}

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  p { margin: 0; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); max-width: 30em; }
  .quiet colony-icon { color: var(--colony-color-text-faint); }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); }

  .counts { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4); flex: none; }
  .count { display: flex; align-items: baseline; gap: 5px; color: var(--colony-color-text-muted); }
  .count b { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); color: var(--colony-color-text); }
  .count.waiting b { color: var(--colony-color-degraded); }
  .count.failed b { color: var(--colony-color-down); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: var(--colony-space-2); flex: none; }
  .agent { --c: var(--colony-color-accent); min-width: 0; display: flex; flex-direction: column; gap: var(--colony-space-1);
    padding: var(--colony-space-3); border-radius: var(--colony-radius); color: inherit; text-decoration: none;
    border: 1px solid color-mix(in srgb, var(--c) 38%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--c) 14%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised) 75%); }
  .agent.waiting { --c: var(--colony-color-degraded); }
  .agent.failed { --c: var(--colony-color-down); }
  .agent.done { background: var(--colony-color-surface-raised); border-color: var(--colony-color-border); --c: var(--colony-color-text-faint); }
  a.agent { transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  a.agent:hover { border-color: var(--c); }
  a:focus-visible, button:focus-visible, .day:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .doing { display: flex; align-items: center; gap: 7px; font-size: var(--colony-text-xs); min-width: 0; }
  .doing .what { flex: 1; font-weight: var(--colony-weight-medium); }
  .doing .when { flex: none; color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); flex: none; }
  .working .dot, .waiting .dot { animation: pulse 1.8s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: 0.35; } }
  @media (prefers-reduced-motion: reduce) { .dot { animation: none !important; } }
  .title { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); line-height: 1.3;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .done .title { font-weight: var(--colony-weight-medium); }
  .facts { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); display: flex; align-items: center; gap: 5px; min-width: 0; }
  .facts colony-icon { flex: none; }

  .hero { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 var(--colony-space-2); flex: none; }
  .hero b { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.2; }
  .hero span { color: var(--colony-color-text-muted); }
  .usage { flex: 1 0 auto; display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .plot { position: relative; flex: 1 0 64px; max-height: 260px; display: flex; flex-direction: column; }
  .days { position: relative; flex: 1; min-height: 0; display: flex; align-items: stretch; gap: 2px; border-bottom: 1px solid var(--colony-color-border); }
  .grid { position: absolute; inset: 0 0 auto; border-top: 1px dashed var(--colony-color-border); }
  .grid span { position: absolute; right: 0; top: 2px; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .day { flex: 1; min-width: 0; max-width: 44px; margin: 0 auto; display: flex; align-items: flex-end; border: 0; padding: 0; background: none; border-radius: 4px 4px 0 0; }
  .day i { display: block; width: 100%; max-width: 24px; margin: 0 auto; border-radius: 4px 4px 0 0; background: var(--colony-color-accent); }
  .day:hover, .day:focus-visible { background: color-mix(in srgb, var(--colony-color-text) 7%, transparent); }
  .axis { display: flex; justify-content: space-between; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); padding-top: 2px; }
  .tip { position: absolute; top: 0; z-index: 1; pointer-events: none; padding: var(--colony-space-1) var(--colony-space-2); white-space: nowrap;
    border-radius: var(--colony-radius-sm); border: 1px solid var(--colony-color-border); background: var(--colony-color-surface); font-size: var(--colony-text-xs);
    box-shadow: var(--colony-shadow); display: flex; flex-direction: column; }
  .tip b { font-size: var(--colony-text-sm); }
  .tip span { color: var(--colony-color-text-muted); }
  [hidden] { display: none !important; }
  .tops { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: var(--colony-space-2) var(--colony-space-5); flex: none; }
  .top { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .top h4 { margin: 0; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted); }
  .share { display: grid; grid-template-columns: 1fr auto; gap: 2px var(--colony-space-2); }
  .share .num { font-variant-numeric: tabular-nums; }
  .share .track { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: var(--colony-color-border); overflow: hidden; }
  .share .track i { display: block; height: 100%; border-radius: 2px; background: var(--colony-color-accent); }

  .limits { display: flex; flex-direction: column; justify-content: center; gap: var(--colony-space-4); flex: 1; }
  .limit { display: flex; flex-direction: column; gap: 3px; }

  @container (max-width: 380px) {
    .counts { column-gap: var(--colony-space-3); }
    .count { font-size: var(--colony-text-xs); }
    .count b { font-size: var(--colony-text-md); }
  }
  /* Small tiles: the cards say it all. */
  @container (max-width: 380px) and (max-height: 230px) { .counts { display: none; } }
  @container (max-height: 270px) { .tops { display: none; } }
  @container (max-height: 170px) { .usage .note { display: none; } .quiet colony-icon { display: none; } .limits { gap: var(--colony-space-2); } }
`;

const HOUR = 3_600_000;
const SETUP = '/admin/m/claude-code/setup';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "claude-opus-5-6[1m]" as people know it: "Opus 5.6". */
export function modelName(id: string) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=$|[-[@:])/.exec(
    id.replace(/^.*\.(?=claude-)/, ''),
  );
  if (!m) return id;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

export function short(n: number) {
  if (n < 1000) return String(Math.round(n));
  for (const [size, unit] of [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ] as const) {
    // 999,960 is "1.0M", not "1000k".
    if (n >= size * 0.9995) {
      const v = n / size;
      return `${v.toFixed(v < 99.95 ? 1 : 0).replace(/\.0$/, '')}${unit}`;
    }
  }
  return String(Math.round(n));
}
/** Millionths of a dollar. */
const dollars = (n: number) => `$${(n / 1e6).toFixed(n >= 1e9 ? 0 : 2)}`;

export function lasted(ms: number) {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ${min % 60} min` : plural(Math.floor(h / 24), 'day');
}

function quiet(title: string, text: string, more?: Child) {
  return el('div', 'quiet', icon('terminal', 28), el('b', '', title), el('span', '', text), more);
}

abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.#queue();
  }
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      // Keep the place in a long list over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      this.#root.replaceChildren(
        el('style', '', CSS),
        ...(this.data ? [el('div', 'pad', ...this.view(this.data))] : []),
      );
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Child[];

  /** Nothing is connected: only an admin can change that. */
  protected unconnected() {
    const c = this.context;
    if (!c?.runAction || c.readOnly)
      return quiet(
        'Claude Code isn’t connected yet',
        'An admin connects it on the Claude Code page.',
      );
    const go = document.createElement('colony-button');
    go.setAttribute('size', 'sm');
    go.textContent = 'Connect';
    go.addEventListener('click', () => c.navigate(SETUP));
    return quiet(
      'Claude Code isn’t connected yet',
      'Connect a computer or a cloud environment to see its agents here.',
      go,
    );
  }
}

class Agents extends Base<AgentsData> {
  protected view(d: AgentsData): Child[] {
    if (!d.connected && !d.agents.length) return [this.unconnected()];
    if (!d.agents.length)
      return [quiet('No agents right now', 'They appear here as soon as Claude Code gets a task.')];
    const count = (state: AgentRow['state'], label: string) => {
      const n = d.agents.filter((a) => a.state === state).length;
      return n > 0 && el('span', `count ${state}`, el('b', '', String(n)), el('span', '', label));
    };
    return [
      el(
        'div',
        'counts',
        count(
          'waiting',
          d.agents.filter((a) => a.state === 'waiting').length === 1 ? 'needs you' : 'need you',
        ),
        count('failed', 'failed'),
        count('working', 'working'),
        count('done', 'done'),
      ),
      el('div', 'cards', ...d.agents.map((a) => this.#card(a))),
    ];
  }

  #card(a: AgentRow) {
    const card = a.url ? el('a', `agent ${a.state}`) : el('div', `agent ${a.state}`);
    if (card instanceof HTMLAnchorElement) {
      card.href = a.url!;
      card.target = '_blank';
      card.rel = 'noopener';
    }
    const place = a.cloud ? 'Cloud' : a.machine;
    const helpers = a.helpers > 0 && plural(a.helpers, 'helper');
    const what = !helpers
      ? a.what
      : /helpers/.test(a.what)
        ? `Waiting for ${helpers}`
        : `${a.what} · ${helpers}`;
    const facts = [
      a.title ? a.project : '',
      place,
      a.model && modelName(a.model),
      a.tokens > 0 && `${short(a.tokens)} tokens`,
      // Worth knowing once it is nearly full.
      a.context !== null && a.context >= 60 && `context ${Math.round(a.context)}%`,
    ].filter(Boolean);
    const line = el('span', 'cut', facts.join(' · '));
    line.title = facts.join(' · ');
    const passed = Date.now() - a.since;
    card.append(
      el(
        'div',
        'doing',
        el('span', 'dot'),
        el('span', 'what cut', what),
        el(
          'span',
          'when',
          a.state === 'done' && passed >= 60_000 ? `${lasted(passed)} ago` : lasted(passed),
        ),
      ),
      el('div', 'title', a.title || a.project || 'Claude session'),
      el('div', 'facts', icon(a.cloud ? 'cloud' : 'terminal', 13), line),
    );
    return card;
  }
}

class Usage extends Base<UsageData> {
  protected view(d: UsageData): Child[] {
    const cost = d.show === 'cost';
    const of = (s: { fresh: number; cost: number }) => (cost ? s.cost : s.fresh);
    const text = (s: { fresh: number; cost: number }) => (cost ? dollars(s.cost) : short(s.fresh));
    if (!of(d.total))
      return [
        d.connected
          ? quiet('Nothing used yet', `No tokens were reported in the last ${d.days.length} days.`)
          : this.unconnected(),
      ];
    const today = d.days.at(-1)!;
    return [
      el(
        'div',
        'usage',
        el(
          'div',
          'hero',
          el('b', '', text(d.total)),
          el(
            'span',
            '',
            `${cost ? 'at API prices' : 'tokens'} in ${d.days.length} days · ${text(today)} today`,
          ),
        ),
        this.#plot(d, of, text),
        el(
          'p',
          'note',
          cost
            ? 'What each day would cost at API prices, by Claude Code’s own estimate. A Claude plan isn’t charged this.'
            : `Tokens Claude read or wrote each day. Another ${short(d.total.cached)} were text it had read before, which counts for far less.`,
        ),
      ),
      el(
        'div',
        'tops',
        d.projects.length > 0 &&
          this.#top('By project', d.projects, of, text, (n) => n || 'No project'),
        d.models.length > 0 && this.#top('By model', d.models, of, text, modelName),
      ),
    ];
  }

  #plot(
    d: UsageData,
    of: (s: UsageData['total']) => number,
    text: (s: UsageData['total']) => string,
  ) {
    const max = Math.max(...d.days.map(of));
    const label = (day: string) =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
    const tip = el('div', 'tip');
    tip.hidden = true;
    const peak = d.days.find((x) => of(x) === max)!;
    const bars = d.days.map((x, i) => {
      const bar = el('i');
      bar.style.height = of(x) ? `max(3px, ${((of(x) / max) * 100).toFixed(1)}%)` : '0';
      const day = el('div', 'day', bar);
      day.tabIndex = 0;
      day.setAttribute('role', 'img');
      day.setAttribute('aria-label', `${label(x.day)}: ${text(x)}`);
      const show = () => {
        tip.replaceChildren(
          el('b', '', text(x)),
          el('span', '', label(x.day)),
          el(
            'span',
            '',
            d.show === 'cost' ? `${short(x.fresh)} tokens` : `${short(x.cached)} read again`,
          ),
        );
        const right = i >= d.days.length / 2;
        const at = `calc(${((right ? d.days.length - i : i + 1) / d.days.length) * 100}% + 4px)`;
        tip.style.left = right ? 'auto' : at;
        tip.style.right = right ? at : 'auto';
        tip.hidden = false;
      };
      const hide = () => (tip.hidden = true);
      day.addEventListener('pointerenter', show);
      day.addEventListener('pointerleave', hide);
      day.addEventListener('focus', show);
      day.addEventListener('blur', hide);
      return day;
    });
    return el(
      'div',
      'plot',
      el('div', 'days', el('div', 'grid', el('span', '', text(peak))), ...bars, tip),
      el('div', 'axis', el('span', '', label(d.days[0]!.day)), el('span', '', 'Today')),
    );
  }

  #top(
    heading: string,
    rows: UsageData['projects'],
    of: (s: UsageData['total']) => number,
    text: (s: UsageData['total']) => string,
    name: (n: string) => string,
  ) {
    const sorted = rows.filter((r) => of(r) > 0).sort((a, b) => of(b) - of(a));
    const total = sorted.reduce((n, r) => n + of(r), 0);
    const share = (label: string, r: UsageData['total']) => {
      const fill = el('i');
      fill.style.width = `${(of(r) / total) * 100}%`;
      const title = el('span', 'cut', label);
      title.title = label;
      return el('div', 'share', title, el('span', 'num', text(r)), el('div', 'track', fill));
    };
    const rest = sorted.slice(sorted.length > 4 ? 3 : 4);
    const others = { fresh: 0, cached: 0, cost: 0 };
    for (const r of rest) {
      others.fresh += r.fresh;
      others.cost += r.cost;
    }
    return el(
      'div',
      'top',
      el('h4', '', heading),
      ...sorted.slice(0, sorted.length > 4 ? 3 : 4).map((r) => share(name(r.name), r)),
      rest.length > 0 && share(`${rest.length} others`, others),
    );
  }
}

const LIMIT = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  spend_limit: 'Spending limit',
};

class Limits extends Base<LimitsData> {
  protected view(d: LimitsData): Child[] {
    if (!d.limits.length)
      return [
        d.connected
          ? quiet(
              'No plan limits yet',
              'Claude Code shares them on a connected computer that is signed in with a Pro or Max plan.',
            )
          : this.unconnected(),
      ];
    const now = Date.now();
    const f = this.context?.format;
    const latest = Math.max(...d.limits.map((l) => l.at));
    return [
      el(
        'div',
        'limits',
        ...d.limits.map((l) => {
          const over = l.resetsAt <= now;
          const meter = document.createElement('colony-meter');
          const set = {
            label: LIMIT[l.id],
            value: String(over ? 0 : Math.round(l.used)),
            max: '100',
            unit: '%',
            warn: '75',
            crit: '90',
          };
          for (const [k, v] of Object.entries(set)) meter.setAttribute(k, v);
          const at = f?.dateTime(new Date(l.resetsAt).toISOString()) ?? '';
          return el(
            'div',
            'limit',
            meter,
            el(
              'span',
              'note',
              over
                ? `Started over ${at}; nothing reported since.`
                : `Resets ${at}, in ${lasted(l.resetsAt - now)}.`,
            ),
          );
        }),
      ),
      el(
        'p',
        'note',
        now - latest > HOUR
          ? `As of ${lasted(now - latest)} ago. It updates while Claude Code is used on a connected computer.`
          : 'The share of your plan used so far. It updates while Claude Code is used on a connected computer.',
      ),
    ];
  }
}

const PAGE = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  p, h2, h3, ol { margin: 0; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-3); padding: var(--colony-space-4); max-width: 860px; }
  h2 { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .head { display: flex; align-items: center; gap: var(--colony-space-2); }
  .head h2 { flex: 1; }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-4); display: flex; flex-direction: column; gap: var(--colony-space-3); min-width: 0; }
  .list { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .list .card { flex-direction: row; flex-wrap: wrap; align-items: center; padding: var(--colony-space-3); }
  .about { flex: 1 1 200px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .about b { font-weight: var(--colony-weight-medium); overflow-wrap: anywhere; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .warn { color: var(--colony-color-degraded); }
  .error { color: var(--colony-color-down); }
  .fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr)); gap: var(--colony-space-3); }
  label { display: flex; flex-direction: column; gap: var(--colony-space-1); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); min-width: 0; }
  input, select { font: inherit; font-size: var(--colony-text-sm); color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); min-width: 0; }
  input:focus-visible, select:focus-visible, pre:focus-visible, summary:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .buttons { display: flex; flex-wrap: wrap; gap: var(--colony-space-2); }
  ol { padding-inline-start: 1.4em; display: flex; flex-direction: column; gap: var(--colony-space-3); }
  li > *, details > * + * { margin-top: var(--colony-space-2); }
  pre { margin: 0; max-height: 220px; overflow: auto; padding: var(--colony-space-3); border-radius: var(--colony-radius); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); font-family: var(--colony-font-mono); font-size: var(--colony-text-xs); white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }
  summary { cursor: pointer; color: var(--colony-color-text-muted); }
  [hidden] { display: none !important; }
`;

type Kind = 'windows' | 'unix' | 'cloud';
const REPORTS = { status: 'status', usage: 'tokens', limits: 'plan limits' };

function button(text: string, variant: string, onClick: () => void) {
  const b = document.createElement('colony-button');
  b.setAttribute('variant', variant);
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

/** The clipboard API only exists on https. */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', '', text);
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

class Setup extends HTMLElement {
  #data: SetupData | null = null;
  #context: PageElementContext | null = null;
  #built = false;
  #busy = false;
  readonly #root = this.attachShadow({ mode: 'open' });
  #list = el('div', 'list');
  #form = el('form', 'card');
  #name = el('input');
  #kind = el('select');
  #address = el('input');
  #hint = el('p', 'note warn');
  #message = el('p', 'note');
  #steps = el('div', 'card');
  #open = button('Connect a computer', 'primary', () => this.#show(true));

  get data() {
    return this.#data;
  }
  set data(v: SetupData | null) {
    this.#data = v;
    this.#render();
  }
  get context() {
    return this.#context;
  }
  set context(v: PageElementContext | null) {
    this.#context = v;
    this.#render();
  }
  connectedCallback() {
    this.#render();
  }

  #build() {
    this.#built = true;
    this.#name.required = true;
    this.#name.maxLength = 60;
    this.#name.placeholder = 'Office PC';
    for (const [value, text] of [
      ['windows', 'A Windows computer'],
      ['unix', 'A Mac or Linux computer'],
      ['cloud', 'A cloud environment (claude.ai/code)'],
    ]) {
      const o = el('option', '', text);
      o.value = value!;
      this.#kind.append(o);
    }
    this.#kind.value = /windows/i.test(navigator.userAgent) ? 'windows' : 'unix';
    this.#address.value = location.origin;
    this.#address.required = true;
    this.#address.setAttribute('autocapitalize', 'off');
    this.#kind.addEventListener('change', () => this.#check());
    this.#address.addEventListener('input', () => this.#check());
    const field = (text: string, input: HTMLElement) => el('label', '', text, input);
    const go = button('Continue', 'primary', () => {});
    go.setAttribute('type', 'submit');
    this.#form.append(
      el('h3', '', 'Connect Claude Code'),
      el(
        'div',
        'fields',
        field('Where it runs', this.#kind),
        field('Name', this.#name),
        field('Colony’s address, as seen from there', this.#address),
      ),
      this.#hint,
      el(
        'div',
        'buttons',
        go,
        button('Cancel', 'ghost', () => this.#show(false)),
      ),
    );
    this.#form.hidden = true;
    this.#steps.hidden = true;
    this.#form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.#busy) return;
      this.#busy = true;
      void this.#connect().finally(() => (this.#busy = false));
    });
    this.#root.replaceChildren(
      el('style', '', PAGE),
      el(
        'div',
        'page',
        el('div', 'head', el('h2', '', 'Claude Code'), this.#open),
        el(
          'p',
          'note',
          'Claude Code reports to Colony by itself what each agent is doing and how many tokens it uses. Colony only watches: it can’t give an agent orders. Prompts, answers and file contents are not kept.',
        ),
        this.#form,
        this.#steps,
        this.#message,
        this.#list,
      ),
    );
    this.#check();
  }

  /** Whether the address works from there. */
  #check() {
    const origin = originOf(this.#address.value);
    this.#hint.textContent =
      this.#kind.value === 'cloud' && origin && isPrivate(origin)
        ? 'This address only works on your own network. A cloud environment needs the address that works from outside.'
        : origin?.startsWith('http:')
          ? 'Without https, others on the network could read what is sent.'
          : '';
    this.#hint.hidden = !this.#hint.textContent;
  }

  #show(open: boolean) {
    this.#form.hidden = !open;
    if (open) {
      this.#steps.hidden = true;
      this.#say('');
      this.#name.focus();
    }
    this.#render();
  }

  #say(text: string, error = false) {
    this.#message.className = error ? 'note error' : 'note';
    this.#message.setAttribute('role', error ? 'alert' : 'status');
    this.#message.textContent = text;
  }

  async #run(action: string, params: Record<string, unknown>): Promise<ActionRunResult | null> {
    try {
      const r = await this.#context!.runAction!(`claude-code.${action}`, null, params);
      return r.status === 'cancelled' ? null : r;
    } catch (err) {
      this.#say((err as Error).message, true);
      return null;
    }
  }

  async #connect() {
    const colony = originOf(this.#address.value);
    const name = this.#name.value.trim();
    if (!name) return;
    if (!colony) return this.#say('That isn’t a web address.', true);
    const r = await this.#run('connect', { name });
    const id = (r?.data as { id?: string } | undefined)?.id;
    if (!id) return;
    try {
      const { token } = await this.#context!.load<{ token: string | null }>({ token: id });
      if (!token) throw new Error('Colony lost the key. Disconnect this one and connect it again.');
      this.#explain({ colony, id, token }, this.#kind.value as Kind, name);
      this.#form.hidden = true;
      this.#name.value = '';
    } catch (err) {
      this.#say((err as Error).message, true);
    }
    this.#context?.refresh?.();
    this.#render();
  }

  #explain(t: Target, kind: Kind, name: string) {
    const block = (label: string, text: string) => {
      const pre = el('pre', '', text);
      pre.tabIndex = 0;
      const b = button(label, 'secondary', () => {
        void copy(text).then((ok) => (b.textContent = ok ? 'Copied' : 'Select the text instead'));
      });
      return { pre, b };
    };
    const steps = el('ol');
    if (kind === 'cloud') {
      const host = block('Copy domain', new URL(t.colony).hostname);
      const env = block('Copy variables', envLines(t));
      steps.append(
        el('li', '', 'At claude.ai/code, open the settings of the environment your sessions use.'),
        el('li', '', 'Under Network access, add this to the allowed domains:', host.pre, host.b),
        el('li', '', 'Add these to its Environment variables and save:', env.pre, env.b),
        el(
          'li',
          '',
          'New sessions report from then on. Sessions that already run don’t. Cloud sessions can’t say whether they finished or have a question, so Colony shows “Finished, or waiting for you”. They don’t report plan limits either.',
        ),
      );
    } else {
      const windows = kind === 'windows';
      const ask = block('Copy message', request(t, windows));
      const file = block('Copy settings', settingsText(t, windows));
      steps.append(
        el(
          'li',
          '',
          'Copy this message and send it to Claude Code on that computer. It adds the settings and keeps the ones you have.',
          el('div', 'buttons', ask.b),
          el('details', '', el('summary', '', 'Show the message'), ask.pre),
          el(
            'details',
            '',
            el('summary', '', 'Or add the settings yourself'),
            el(
              'p',
              'note',
              `They go into ${windows ? '%USERPROFILE%\\.claude\\settings.json' : '~/.claude/settings.json'}, next to what is there.`,
            ),
            file.pre,
            file.b,
          ),
        ),
        el(
          'li',
          '',
          'Close Claude Code and start it again. It appears below as soon as you send it something.',
        ),
      );
    }
    this.#steps.replaceChildren(
      el('h3', '', `Finish connecting ${name}`),
      steps,
      el(
        'p',
        'note',
        'This is shown only once: it holds a key that can do nothing but report to this page. Lost it? Disconnect and connect again.',
      ),
      el(
        'div',
        'buttons',
        button('Done', 'primary', () => {
          this.#steps.hidden = true;
          this.#steps.replaceChildren();
        }),
      ),
    );
    this.#steps.hidden = false;
    this.#say('');
  }

  #render() {
    if (!this.#built) this.#build();
    const admin = !!this.#context?.runAction && !this.#context.readOnly;
    this.#open.hidden = !admin || !this.#form.hidden;
    const d = this.#data;
    if (!d) return;
    const relative = (at: string) => this.#context?.format.relative(at) ?? '';
    this.#list.replaceChildren(
      ...d.computers.map((c) => {
        const parts = c.reports.map((r) => REPORTS[r]).join(', ');
        const card = el(
          'div',
          'card',
          el(
            'div',
            'about',
            el('b', '', c.name),
            el(
              'span',
              'note',
              c.lastReceivedAt
                ? `Last heard ${relative(c.lastReceivedAt)}${parts && ` · reports ${parts}`}`
                : 'Nothing heard from it yet.',
            ),
          ),
        );
        if (admin)
          card.append(
            button('Disconnect', 'ghost', () => {
              void this.#run('disconnect', { id: c.id }).then((r) => {
                if (!r) return;
                this.#say(`${c.name} is disconnected. You can take its settings out there, too.`);
                this.#context?.refresh?.();
              });
            }),
          );
        return card;
      }),
    );
    if (!d.computers.length && this.#form.hidden && this.#steps.hidden)
      this.#list.append(el('p', 'note', 'Nothing is connected yet.'));
  }
}

export function register() {
  customElements.define('colony-claude-code-agents', Agents);
  customElements.define('colony-claude-code-usage', Usage);
  customElements.define('colony-claude-code-limits', Limits);
  customElements.define('colony-claude-code-setup', Setup);
}
