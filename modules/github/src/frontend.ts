import type { ElementContext } from '@colony/sdk';
import type { CheckRow, ChecksData, OverviewData, PullsData, ReleasesData } from './backend.ts';
import type { Outcome, Pull, Release } from './github.ts';

/**
 * GitHub's widgets, drawn with design-system tokens; text goes in through textContent. The shell
 * draws the error and stale states around them.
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
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --ok: var(--colony-color-up); --wait: var(--colony-color-degraded); --bad: var(--colony-color-down); --off: var(--colony-color-text-faint); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-3); overflow-y: auto; }
  .passed { --tone: var(--ok); } .running { --tone: var(--wait); } .failed { --tone: var(--bad); } .none { --tone: var(--off); } .accent { --tone: var(--colony-color-accent); }
  a { color: inherit; text-decoration: none; }
  a:hover { text-decoration: underline; }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius-sm); }
  p { margin: 0; }
  .muted, .note, .sub { color: var(--colony-color-text-muted); }
  .note, .sub { font-size: var(--colony-text-xs); }
  .note { flex: none; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); }
  .pill { flex: none; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-pill);
    color: var(--tone); background: color-mix(in srgb, var(--tone) 16%, transparent); }

  .face { position: relative; flex: none; width: 34px; height: 34px; }
  .face img, .face .letter { width: 100%; height: 100%; box-sizing: border-box; border-radius: 50%; display: grid; place-items: center; object-fit: cover;
    background: color-mix(in srgb, var(--colony-color-text) 10%, transparent); font-weight: var(--colony-weight-bold); }
  .face.square img, .face.square .letter { border-radius: var(--colony-radius-sm); }
  .face .badge { position: absolute; right: -4px; bottom: -4px; width: 16px; height: 16px; border-radius: 50%; display: grid; place-items: center;
    background: var(--tone); color: var(--colony-color-surface); box-shadow: 0 0 0 2px var(--colony-color-surface); }

  .hero { display: flex; align-items: center; gap: var(--colony-space-3); flex: none; min-width: 0; }
  .orb { flex: none; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: var(--tone);
    background: color-mix(in srgb, var(--tone) 16%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone) 40%, transparent); }
  .hero .big { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium); line-height: 1.2; }
  .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: var(--colony-space-2); flex: none; }
  .tile { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); background: color-mix(in srgb, var(--tone) 7%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 22%, transparent); }
  .tile > b { flex: none; min-width: 34px; text-align: center; font-size: var(--colony-text-xl, 1.5rem); font-variant-numeric: tabular-nums; line-height: 1; }
  .tile .version { font-weight: var(--colony-weight-medium); }
  .list { display: flex; flex-direction: column; gap: var(--colony-space-1); flex: none; }
  .problem { display: flex; gap: var(--colony-space-2); align-items: baseline; min-width: 0; }

  .rows { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .pull { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); border: 1px solid color-mix(in srgb, var(--tone) 26%, transparent);
    background: linear-gradient(100deg, color-mix(in srgb, var(--tone) 13%, transparent), color-mix(in srgb, var(--tone) 3%, transparent) 55%); }
  .pull .title { font-weight: var(--colony-weight-medium); }
  .pull.draft .title { font-weight: inherit; color: var(--colony-color-text-muted); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: var(--colony-space-3); align-items: start; }
  .card { min-width: 0; padding: var(--colony-space-3); border-radius: var(--colony-radius); display: flex; flex-direction: column; gap: var(--colony-space-2);
    border: 1px solid color-mix(in srgb, var(--tone) 26%, transparent);
    background: linear-gradient(135deg, color-mix(in srgb, var(--tone) 14%, transparent), color-mix(in srgb, var(--tone) 3%, transparent) 60%); }
  .top { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .card .face { width: 26px; height: 26px; }
  .card .name { font-weight: var(--colony-weight-medium); }
  .card .top .name { flex: 1; }
  .bars { display: flex; align-items: flex-end; gap: 3px; height: 34px; }
  .bars i { flex: 1 1 0; max-width: 12px; min-width: 2px; border-radius: 2px; background: var(--tone); }
  .bars i.running { animation: pulse 1.6s ease-in-out infinite; }
  .why { color: var(--tone); }

  .release { padding: var(--colony-space-2) var(--colony-space-3); flex-direction: row; align-items: center; gap: var(--colony-space-3); }
  .release .face { width: 42px; height: 42px; }
  .release .line { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .release .version { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium); line-height: 1.2; }

  @keyframes pulse { 50% { opacity: .35; } }
  @media (prefers-reduced-motion: reduce) { .bars i.running { animation: none; } }
  @container (max-width: 300px) {
    .tiles { grid-template-columns: 1fr; }
    .hero .big { white-space: normal; font-size: var(--colony-text-md); }
    .pull > .pill { display: none; }
  }
  @container (max-height: 170px) {
    .pad { gap: var(--colony-space-2); }
    .orb { width: 28px; height: 28px; }
    .hero .big { font-size: var(--colony-text-md); }
    .hero .sub { display: none; }
    .tile { padding: var(--colony-space-1) var(--colony-space-2); gap: var(--colony-space-2); }
    .tile > b { font-size: var(--colony-text-lg); }
  }
`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function link(href: string | null, cls: string, ...children: Child[]) {
  if (!href) return el('span', `cut ${cls}`, ...children);
  const a = el('a', `cut ${cls}`, ...children);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

const shortName = (repo: string) => repo.split('/')[1] ?? repo;

/** A picture, or the first letter while there is none. */
function face(pictures: Record<string, string>, url: string | null, name: string, square = false) {
  const src = url ? pictures[url] : undefined;
  let inner: HTMLElement;
  if (src) {
    const img = el('img');
    img.src = src;
    img.alt = '';
    inner = img;
  } else inner = el('span', 'letter', (name[0] ?? '?').toUpperCase());
  return el('span', `face${square ? ' square' : ''}`, inner);
}

const GLYPH: Record<Outcome, string | null> = {
  passed: 'check',
  failed: 'x',
  running: 'clock',
  none: null,
};

const duration = (s: number) =>
  s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;

/** Shared plumbing: the shell sets these properties; render once per task. */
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
      const style = el('style', '', CSS);
      // Keep the place in a long list over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      this.#root.replaceChildren(style, ...(this.data ? [this.view(this.data)] : []));
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node;

  protected ago(t: string | null) {
    return t && this.context ? this.context.format.relative(t) : '';
  }
  protected when(t: string | null) {
    return t && this.context ? this.context.format.dateTime(t) : '';
  }
}

const notes = (list: string[]) => list.map((n) => el('p', 'note', n));

class Overview extends Base<OverviewData> {
  protected view(d: OverviewData) {
    const { passed, failed, running } = d.checks;
    const total = passed + failed + running;
    const tone: Outcome = failed ? 'failed' : running ? 'running' : total ? 'passed' : 'none';
    const title = failed
      ? failed === 1
        ? `Checks failed on ${shortName(d.problems[0]?.repo ?? 'a repository')}`
        : `Checks failed on ${failed} repositories`
      : running
        ? 'Checks are running'
        : total
          ? 'All checks passed'
          : 'No checks to show';
    const sub = total ? `${plural(total, 'repository', 'repositories')} with checks` : '';
    const hero = el(
      'div',
      `hero ${tone}`,
      el(
        'div',
        'orb',
        icon(
          tone === 'failed'
            ? 'alert'
            : tone === 'running'
              ? 'clock'
              : tone === 'none'
                ? 'minus'
                : 'check',
          20,
        ),
      ),
      el('div', 'body', el('span', 'big cut', title), sub && el('span', 'sub cut', sub)),
    );
    const { open, failed: broken, forMe } = d.pulls;
    const pulls = el(
      'div',
      `tile ${broken ? 'failed' : open ? 'accent' : 'none'}`,
      el('b', '', String(open)),
      el(
        'div',
        'body',
        el('span', 'cut', open === 1 ? 'open pull request' : 'open pull requests'),
        el(
          'span',
          'sub cut',
          [forMe ? `${forMe} to review` : null, broken ? `${broken} failed` : null]
            .filter(Boolean)
            .join(' · ') || (open ? 'nothing failed' : 'nothing waiting'),
        ),
      ),
    );
    const r = d.release;
    const release =
      r &&
      el(
        'div',
        'tile accent',
        face(d.pictures, r.avatar, r.repo, true),
        el(
          'div',
          'body',
          link(r.url, 'version', r.version),
          el('span', 'sub cut', `${shortName(r.repo)} · ${this.ago(r.publishedAt)}`),
        ),
      );
    if (release && r) release.title = `Latest release: ${r.repo} ${r.version}`;
    return el(
      'div',
      'pad',
      hero,
      el('div', 'tiles', pulls, release),
      d.problems.length > 0 &&
        el(
          'div',
          'list',
          ...d.problems.map((p) =>
            el(
              'div',
              'problem failed',
              el('span', 'dot'),
              el(
                'div',
                'body',
                link(p.url, '', `${p.workflow} on ${shortName(p.repo)}`),
                el('span', 'sub cut', `${p.branch} · failed ${this.ago(p.at)}`),
              ),
            ),
          ),
        ),
      ...notes(d.notes),
    );
  }
}

class Pulls extends Base<PullsData> {
  #row(p: Pull) {
    const who = face(this.data!.pictures, p.avatar, p.author);
    const glyph = GLYPH[p.checks];
    if (glyph) who.append(el('span', `badge ${p.checks}`, icon(glyph, 11)));
    const pill = p.forMe
      ? el('span', 'pill accent', 'your review')
      : p.draft
        ? el('span', 'pill none', 'draft')
        : p.checks === 'failed'
          ? el('span', 'pill failed', 'failed')
          : null;
    const row = el(
      'div',
      `pull ${p.checks}${p.draft ? ' draft' : ''}`,
      who,
      el(
        'div',
        'body',
        link(p.url, 'title', p.title),
        el(
          'span',
          'sub cut',
          `${shortName(p.repo)} #${p.number} · ${p.author} · ${this.ago(p.updatedAt)}`,
        ),
      ),
      pill,
    );
    row.title = [
      p.title,
      `${p.repo} #${p.number}`,
      p.checks === 'failed'
        ? `failed: ${p.failed.join(', ')}`
        : p.checks === 'running'
          ? 'checks are running'
          : p.checks === 'passed'
            ? 'checks passed'
            : null,
      p.createdAt && `opened ${this.when(p.createdAt)}`,
    ]
      .filter(Boolean)
      .join(' · ');
    return row;
  }

  protected view(d: PullsData) {
    return el(
      'div',
      'pad',
      d.pulls.length > 0 && el('div', 'rows', ...d.pulls.map((p) => this.#row(p))),
      !d.pulls.length && el('p', 'muted', 'No open pull requests.'),
      ...notes(d.notes),
    );
  }
}

class ChecksView extends Base<ChecksData> {
  #card(c: CheckRow) {
    // The longest run is the full height; the shortest is still there to see.
    const longest = Math.max(1, ...c.runs.map((r) => r.seconds ?? 0));
    const bars = el('div', 'bars');
    for (const r of c.runs) {
      const bar = el('i', r.outcome);
      bar.style.height = `${r.outcome === 'running' ? 100 : Math.max(14, Math.round(((r.seconds ?? 0) / longest) * 100))}%`;
      bar.title = [
        r.workflow,
        r.outcome === 'none' ? 'cancelled or skipped' : r.outcome,
        r.seconds !== null ? duration(r.seconds) : null,
        this.when(r.startedAt),
        r.title,
      ]
        .filter(Boolean)
        .join(' · ');
      bars.append(bar);
    }
    const count = (o: Outcome) => c.runs.filter((r) => r.outcome === o).length;
    bars.setAttribute('role', 'img');
    bars.setAttribute(
      'aria-label',
      `The last ${plural(c.runs.length, 'run')}: ${count('passed')} passed, ${count('failed')} failed.`,
    );
    const [first] = c.failed;
    const last = c.runs.at(-1);
    const name = link(
      `https://github.com/${c.repo.split('/').map(encodeURIComponent).join('/')}/actions`,
      'name',
      shortName(c.repo),
    );
    name.title = c.repo;
    const state =
      c.outcome === 'failed'
        ? c.running
          ? 'failed, running again'
          : 'failed'
        : c.outcome === 'none'
          ? 'no result'
          : c.outcome;
    return el(
      'div',
      `card ${c.outcome}`,
      el(
        'div',
        'top',
        face(this.data!.pictures, c.avatar, c.repo, true),
        name,
        el('span', 'pill', state),
      ),
      bars,
      first
        ? el(
            'div',
            'sub cut',
            link(first.url, 'why', [...new Set(c.failed.map((f) => f.workflow))].join(', ')),
            ` · ${this.ago(first.startedAt)}${first.title ? ` · ${first.title}` : ''}`,
          )
        : last &&
            el(
              'div',
              'sub cut',
              `${last.workflow} · ${this.ago(last.startedAt)}${last.seconds !== null ? ` · took ${duration(last.seconds)}` : ''}`,
            ),
    );
  }

  protected view(d: ChecksData) {
    return el(
      'div',
      'pad',
      d.repos.length > 0 && el('div', 'cards', ...d.repos.map((c) => this.#card(c))),
      !d.repos.length &&
        el(
          'p',
          'muted',
          d.onlyFailed
            ? 'No failed checks.'
            : 'None of these repositories ran GitHub Actions on its main branch.',
        ),
      d.repos.length > 0 &&
        el('p', 'note', 'Each bar is one run, newest on the right. A taller bar took longer.'),
      ...notes(d.notes),
    );
  }
}

const NEW_MS = 7 * 86_400_000;

class Releases extends Base<ReleasesData> {
  #card(r: Release) {
    const fresh = Date.now() - Date.parse(r.publishedAt) < NEW_MS;
    const card = el(
      'div',
      `card release ${fresh ? 'accent' : 'none'}`,
      face(this.data!.pictures, r.avatar, r.repo, true),
      el(
        'div',
        'body',
        el('span', 'cut', shortName(r.repo)),
        el(
          'div',
          'line',
          link(r.url, 'version', r.version),
          fresh && el('span', 'pill', 'new'),
          r.prerelease && el('span', 'pill running', 'pre-release'),
        ),
        el('span', 'sub cut', [this.ago(r.publishedAt), r.name].filter(Boolean).join(' · ')),
      ),
    );
    card.title = [r.repo, r.version, r.name, this.when(r.publishedAt)].filter(Boolean).join(' · ');
    return card;
  }

  protected view(d: ReleasesData) {
    return el(
      'div',
      'pad',
      d.releases.length > 0 && el('div', 'cards', ...d.releases.map((r) => this.#card(r))),
      !d.releases.length && el('p', 'muted', 'None of these projects has a release.'),
      ...notes(d.notes),
    );
  }
}

export function register() {
  customElements.define('colony-github-overview', Overview);
  customElements.define('colony-github-pulls', Pulls);
  customElements.define('colony-github-checks', ChecksView);
  customElements.define('colony-github-releases', Releases);
}
