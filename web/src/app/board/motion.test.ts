import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COUNT_MS, counter, GLOW_MS, MAX_MOVING, QUIET_MS, WidgetMotion } from './motion.js';

const halfway = (from: string, to: string, locale?: string) =>
  counter(from, to, locale)?.(0.5) ?? null;

it('counts amounts, written the way the widget writes them', () => {
  expect(halfway('40%', '60%')).toBe('50%');
  expect(halfway('$1,000.00', '$2,000.50')).toBe('$1,500.25');
  expect(halfway('CPU 10 %', 'CPU 20 %')).toBe('CPU 15 %');
  expect(halfway('3.2 / 16 GiB', '4.2 / 16 GiB')).toBe('3.7 / 16 GiB');
  expect(halfway('990', '1,010')).toBe('1,000');
  expect(halfway('1.000,5', '2.000,5', 'de')).toBe('1.500,5');
  expect(counter('3', '4.5')!(1)).toBe('4.5');
});

it('leaves everything else alone', () => {
  for (const [from, to] of [
    ['12', '13'], // one step
    ['900 KiB', '1.2 MiB'],
    ['3 running', '9 stopped'],
    ['10:05', '11:45'],
    ['3 PM', '6 PM'],
    ['2026-12-20', '2026-12-27'],
    ['12/20', '12/27'],
    ['10.0.0.4', '10.0.0.9'],
    ['v1.2', 'v1.9'],
    ['node2', 'node7'],
    ['#120', '#180'],
    ['5 min. ago', '20 min. ago'],
    ['2d 3h', '4d 9h'],
    ['007', '012'],
  ] as const) {
    expect(halfway(from, to), `${from} -> ${to}`).toBeNull();
  }
});

let hidden = false;
let reduced = false;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'Date',
      'performance',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ],
  });
  hidden = reduced = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
});
afterEach(() => {
  vi.runAllTimers();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A widget in a card that draws itself again on every update, as the modules do. */
function widget(html: string) {
  const card = document.createElement('article');
  card.className = 'board-item';
  const el = document.createElement('div');
  const root = el.attachShadow({ mode: 'open' });
  root.innerHTML = html;
  card.append(el);
  document.body.append(card);
  const motion = new WidgetMotion(el);
  return {
    root,
    text: () => root.textContent,
    glow: () => card.dataset.glow,
    update(next: string) {
      motion.before();
      root.innerHTML = next;
      motion.after();
    },
  };
}
const row = (name: string, value: string) => `<p><b>${name}</b><i>${value}</i></p>`;

it('counts to the new value and ends on exactly what the widget drew', () => {
  const w = widget(row('CPU', '20%'));
  w.update(row('CPU', '80%'));
  expect(w.text()).toBe('CPU20%');
  vi.advanceTimersByTime(COUNT_MS / 4);
  const between = parseInt(w.text()!.slice(3));
  expect(between).toBeGreaterThan(20);
  expect(between).toBeLessThan(80);
  vi.advanceTimersByTime(COUNT_MS);
  expect(w.text()).toBe('CPU80%');
  expect(vi.getTimerCount()).toBe(0); // no frame loop while nothing moves
});

it('an update while counting starts from the value it was counting to', () => {
  const w = widget(row('CPU', '20%'));
  w.update(row('CPU', '80%'));
  vi.advanceTimersByTime(100);
  w.update(row('CPU', '40%'));
  expect(w.text()).toBe('CPU80%');
  vi.advanceTimersByTime(COUNT_MS + 50);
  expect(w.text()).toBe('CPU40%');
});

it("doesn't write over what the widget draws while counting", () => {
  const w = widget(row('CPU', '20%'));
  w.update(row('CPU', '80%'));
  vi.advanceTimersByTime(100);
  (w.root.querySelector('i')!.firstChild as Text).data = 'off';
  vi.advanceTimersByTime(COUNT_MS);
  expect(w.text()).toBe('CPUoff');
});

it("doesn't count from another row's value, nor in a long table", () => {
  const w = widget(row('a', '10%') + row('b', '90%'));
  w.update(row('b', '90%') + row('a', '10%'));
  expect(w.text()).toBe('b90%a10%');
  const table = (v: string) => row('x', v).repeat(MAX_MOVING + 1);
  const long = widget(table('10%'));
  long.update(table('50%'));
  expect(long.text()).toBe('x50%'.repeat(MAX_MOVING + 1));
});

it('stays still in a hidden tab and with reduced motion', () => {
  const w = widget(row('CPU', '20%'));
  vi.advanceTimersByTime(QUIET_MS.numbers);
  hidden = true;
  w.update(row('CPU', '80%'));
  expect(w.text()).toBe('CPU80%');
  hidden = false;
  reduced = true;
  w.update(row('Memory', '20%'));
  expect(w.text()).toBe('Memory20%');
  expect(w.glow()).toBeUndefined();
});

it('glows once when the words change, not when a list is sorted again', () => {
  const w = widget(row('nginx', 'Running') + row('plex', 'Running'));
  vi.advanceTimersByTime(QUIET_MS.words);
  w.update(row('plex', 'Running') + row('nginx', 'Running'));
  expect(w.glow()).toBeUndefined();
  w.update(row('plex', 'Running') + row('nginx', 'Stopped'));
  expect(w.glow()).toBe('accent');
  vi.advanceTimersByTime(GLOW_MS);
  expect(w.glow()).toBeUndefined();
});

it("doesn't glow for numbers that keep changing, or for time passing", () => {
  const w = widget(row('CPU', '1%') + row('Seen', '1 min. ago'));
  for (let i = 2; i < 80; i++) {
    vi.advanceTimersByTime(10_000);
    w.update(row('CPU', `${i}%`) + row('Seen', `${i} min. ago`));
    expect(w.glow()).toBeUndefined();
  }
  vi.advanceTimersByTime(QUIET_MS.numbers);
  w.update(row('CPU', '79%') + row('Seen', 'yesterday'));
  expect(w.glow()).toBeUndefined();
  w.update(row('CPU', '80%') + row('Seen', 'yesterday'));
  expect(w.glow()).toBe('accent'); // it had been quiet
});

it('glows for a calm number a minute after the board opened', () => {
  const w = widget(row('Containers', '6'));
  vi.advanceTimersByTime(60_000);
  w.update(row('Containers', '5'));
  expect(w.glow()).toBe('accent');
});

it('glows in the color of the new status', () => {
  const dots = (...s: string[]) =>
    s.map((x) => `<colony-status state="${x}"></colony-status>`).join('');
  const w = widget(dots('up', 'up'));
  w.update(dots('up', 'down'));
  expect(w.glow()).toBe('down');
  vi.advanceTimersByTime(QUIET_MS.status);
  w.update(dots('up', 'up'));
  expect(w.glow()).toBe('up');
});
