import type { Sky, Weather } from './backend.ts';

/**
 * The sky behind the greeting: a small drawing after the weather and the time of day. It's a
 * picture, so its colors are its own and not the theme's; the text on it is always white, and
 * every sky is dark enough for that.
 */

export type Phase = 'night' | 'dawn' | 'day' | 'dusk';

const EDGE_MS = 45 * 60_000;
export function phaseOf(now: number, hour: number, w: Weather | null): Phase {
  if (w?.sunrise && w.sunset) {
    if (Math.abs(now - w.sunrise) <= EDGE_MS) return 'dawn';
    if (Math.abs(now - w.sunset) <= EDGE_MS) return 'dusk';
    return now > w.sunrise && now < w.sunset ? 'day' : 'night';
  }
  if (hour >= 6 && hour < 9) return 'dawn';
  if (hour >= 9 && hour < 17) return 'day';
  return hour >= 17 && hour < 20 ? 'dusk' : 'night';
}

const CLEAR: Record<Phase, [string, string, string]> = {
  night: ['#0d1330', '#1a2350', '#2c3a72'],
  dawn: ['#3a3270', '#8f4668', '#bf6a3f'],
  day: ['#15508f', '#1f6cab', '#3380b8'],
  dusk: ['#2b2558', '#6f3566', '#ab4f45'],
};
const GREY: Record<Phase, [string, string, string]> = {
  night: ['#12161f', '#1e2532', '#2e3745'],
  dawn: ['#363b50', '#565468', '#7a6467'],
  day: ['#3a4a5e', '#4c6076', '#61758a'],
  dusk: ['#2a2d40', '#443f55', '#665058'],
};

const isOpen = (sky: Sky | null) => sky === null || sky === 'clear' || sky === 'partly';
const low = (phase: Phase) => phase === 'dawn' || phase === 'dusk';

/** From dark (where the text is) to light. */
export const colorsOf = (sky: Sky | null, phase: Phase) => (isOpen(sky) ? CLEAR : GREY)[phase];

const cloud = (x: number, y: number, s: number, o: number) =>
  `<path transform="translate(${x} ${y}) scale(${s})" fill="#fff" fill-opacity="${o}" d="M14 40a14 14 0 0 1 2-27.8A22 22 0 0 1 58 9a17 17 0 0 1 24 9 11.5 11.5 0 0 1 2 22z"/>`;
const spots = (n: number, draw: (x: number, y: number, i: number) => string) =>
  Array.from({ length: n }, (_, i) =>
    // The same places every time, without a pattern that shows.
    draw(4 + ((i * 97) % 211), 6 + ((i * 53) % 101), i),
  ).join('');

function markup(sky: Sky | null, phase: Phase): string {
  const parts: string[] = [];
  const open = isOpen(sky);
  if (phase === 'night') {
    if (open)
      parts.push(
        spots(
          26,
          (x, y, i) =>
            `<circle cx="${x}" cy="${y}" r="${i % 4 ? 0.7 : 1.2}" fill="#fff" fill-opacity="${i % 3 ? 0.45 : 0.85}"/>`,
        ),
        '<circle cx="138" cy="48" r="48" fill="url(#glow)" opacity="0.35"/>',
        '<path d="M147 62a19 19 0 0 1-14-32 19 19 0 1 0 24 25 19 19 0 0 1-10 7z" fill="#f4eed6"/>',
      );
  } else if (open) {
    const [x, y] = low(phase) ? [120, 112] : [138, 50];
    const color = low(phase) ? '#ffd08a' : '#ffe08a';
    parts.push(
      `<circle cx="${x}" cy="${y}" r="${low(phase) ? 95 : 72}" fill="url(#glow)" opacity="0.75"/>`,
      `<circle cx="${x}" cy="${y}" r="${low(phase) ? 27 : 20}" fill="${color}"/>`,
    );
  }
  if (sky === 'partly') parts.push(cloud(62, 34, 0.8, 0.3), cloud(142, 58, 0.7, 0.4));
  if (sky && !open) {
    parts.push(cloud(16, 14, 1, 0.13), cloud(116, 4, 1.05, 0.18), cloud(68, 34, 1.1, 0.24));
    if (sky === 'fog')
      parts.push(
        [70, 86, 102]
          .map(
            (y, i) =>
              `<path d="M${20 + i * 18} ${y}h${170 - i * 30}" stroke="#fff" stroke-opacity="0.28" stroke-width="5" stroke-linecap="round"/>`,
          )
          .join(''),
      );
    if (sky === 'drizzle' || sky === 'rain' || sky === 'storm')
      parts.push(
        `<g stroke="#bfe0ff" stroke-linecap="round" stroke-width="1.6" stroke-opacity="0.6">${spots(
          sky === 'drizzle' ? 14 : 30,
          (x, y) => `<path d="M${40 + (x % 140)} ${y / 2 + 84}l-4 ${sky === 'drizzle' ? 6 : 12}"/>`,
        )}</g>`,
      );
    if (sky === 'storm')
      parts.push('<path d="M126 74l-14 26h12l-8 24 24-32h-13l9-18z" fill="#ffd75e"/>');
    if (sky === 'snow')
      parts.push(
        spots(
          34,
          (x, y, i) =>
            `<circle cx="${36 + (x % 150)}" cy="${y / 2 + 84}" r="${i % 3 ? 1.6 : 2.4}" fill="#fff" fill-opacity="0.75"/>`,
        ),
      );
  }
  return parts.join('');
}

/** Fixed drawings from this file (nothing from outside), parsed as SVG. */
function draw(attrs: string, inside: string, cls: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" ${attrs}>${inside}</svg>`,
    'image/svg+xml',
  );
  const svg = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
  if (cls) svg.setAttribute('class', cls);
  return svg;
}

/** Hills over the whole width, and the sky's drawing, which keeps its size and place. */
export const scene = (sky: Sky | null, phase: Phase): SVGSVGElement[] => [
  draw(
    'viewBox="0 0 220 160"',
    `<defs><radialGradient id="glow"><stop offset="0" stop-color="#fff2c4" stop-opacity="0.8"/><stop offset="1" stop-color="#fff2c4" stop-opacity="0"/></radialGradient></defs>${markup(sky, phase)}`,
    low(phase) && isOpen(sky) ? 'art low' : 'art',
  ),
  draw(
    'viewBox="0 0 400 100" preserveAspectRatio="none"',
    '<path d="M0 100V78C60 50 130 48 200 66s130 10 200-14v48z" fill="#000" fill-opacity="0.13"/><path d="M0 100V92C70 66 150 70 230 84s120 4 170-8v24z" fill="#000" fill-opacity="0.18"/>',
    'hills',
  ),
];

const SUN =
  '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>';
const HIGH = '<path d="M7 15h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 15z"/>';
const ICONS: Record<Sky | 'moon', string> = {
  clear: SUN,
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  partly:
    '<path d="M9 3.5V5M3.5 9H5M5 5l1 1M13 5l-1 1M6.3 11.2A3.5 3.5 0 1 1 12.6 8"/><path d="M8 20h9a4 4 0 0 0 .5-8 5 5 0 0 0-9.6 1.6A3.2 3.2 0 0 0 8 20z"/>',
  cloudy: '<path d="M7 19h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 19z"/>',
  fog: `${HIGH}<path d="M5 18h14M8 21h8"/>`,
  drizzle: `${HIGH}<path d="M9 18v1M13 18v1M17 18v1"/>`,
  rain: `${HIGH}<path d="M8.5 17.5l-1 3M12.5 17.5l-1 3M16.5 17.5l-1 3"/>`,
  snow: `${HIGH}<path d="M8 19h.010M12 18h.010M16 19h.010M10 21.5h.010M14 21.5h.010"/>`,
  storm: `${HIGH}<path d="M12.5 15l-2 3.5h3l-2 3.5"/>`,
};
export const skyIcon = (sky: Sky, isDay: boolean): SVGSVGElement =>
  draw(
    'viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"',
    ICONS[sky === 'clear' && !isDay ? 'moon' : sky],
    '',
  );
