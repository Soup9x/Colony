import { ColonyElement, esc } from './base.js';

/**
 * Built-in stroke icons (24×24, drawn for Colony, MIT). For app logos use the icon
 * picker (dashboard-icons etc.); these are UI glyphs only.
 */
export const ICONS: Record<string, string> = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
  // A gear (8 teeth); the rays-around-a-circle it replaced read as a sun.
  settings:
    '<path d="M9.09 4.98L9.75 4.74 10.11 2.18H13.89L14.25 4.74 14.91 4.98 15.55 5.28 17.61 3.72 20.28 6.39 18.72 8.45 19.02 9.09 19.26 9.75 21.82 10.11V13.89L19.26 14.25 19.02 14.91 18.72 15.55 20.28 17.61 17.61 20.28 15.55 18.72 14.91 19.02 14.25 19.26 13.89 21.82H10.11L9.75 19.26 9.09 19.02 8.45 18.72 6.39 20.28 3.72 17.61 5.28 15.55 4.98 14.91 4.74 14.25 2.18 13.89V10.11L4.74 9.75 4.98 9.09 5.28 8.45 3.72 6.39 6.39 3.72 8.45 5.28Z"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2 2M14 9l2 2"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.01"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off':
    '<path d="M4 4l16 16M10 6a9 9 0 012-.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-2.6 3.4M6.5 7.5C4 9.4 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 004.4-1.1"/>',
  'chevron-left': '<path d="M15 6l-6 6 6 6"/>',
  'chevron-right': '<path d="M9 6l6 6-6 6"/>',
  'chevron-down': '<path d="M6 9l6 6 6-6"/>',
  'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  external:
    '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 01-2 2H6a2 2 0 01-2-2V8a2 2 0 012-2h4"/>',
  refresh:
    '<path d="M20 11a8 8 0 00-14.3-4.9L4 8"/><path d="M4 4v4h4M4 13a8 8 0 0014.3 4.9L20 16"/><path d="M20 20v-4h-4"/>',
  server:
    '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  'hard-drive':
    '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5.5 13L8 5h8l2.5 8M7 16.5h.01M11 16.5h.01"/>',
  network:
    '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
  router:
    '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M11 16.5h.01M15 13V9M9.5 7a4 4 0 017 0M7.5 4.5a7 7 0 0111 0"/>',
  wifi: '<path d="M2.5 9a14 14 0 0119 0M5.5 12.5a9.5 9.5 0 0113 0M8.5 16a5 5 0 017 0M12 19.5h.01"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  box: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
  home: '<path d="M4 11l8-7 8 7v9a1 1 0 01-1 1h-4v-6H9v6H5a1 1 0 01-1-1z"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l2 2H4z"/><path d="M10 20a2 2 0 004 0"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0"/><path d="M15.5 4.8a3.5 3.5 0 010 6.4M18 14.2a6.5 6.5 0 013.5 5.8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  layout: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M10 10v10"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 000 11H13"/>',
  section:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M7 6.5h4"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16M16 4v16M3 9h5M3 15h5M16 9h5M16 15h5"/>',
  gamepad:
    '<path d="M7.5 7h9a5 5 0 014.9 4.1l.8 4.6a2.6 2.6 0 01-4.6 2L15.5 15h-7l-2.1 2.7a2.6 2.6 0 01-4.6-2l.8-4.6A5 5 0 017.5 7zM8 9.8v3M6.5 11.3h3M15 10.2h.01M17 12.4h.01"/>',
  bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
  flag: '<path d="M5 21V4h14l-2.5 5L19 14H5M5 9h11.5M9.5 4v10M14 4v10"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5.5 3.5-5.5 3.5z"/>',
  gauge: '<path d="M5 18.5a9 9 0 1114 0"/><path d="M12 14l4-5"/><circle cx="12" cy="14" r="1.25"/>',
  battery:
    '<rect x="2.5" y="7" width="16" height="10" rx="2"/><path d="M21.5 11v2M11 9.5L8.5 12.5h4L10 15.5"/>',
  thermometer:
    '<path d="M14 14.2V5.5a2.5 2.5 0 00-5 0v8.7a4.5 4.5 0 105 0z"/><path d="M11.5 9v8"/>',
  chart: '<path d="M4 4v16h16"/><path d="M7.5 15l4-5 3 3 5-6.5"/>',
  hash: '<path d="M9.5 4L7.5 20M16.5 4l-2 16M4.5 9h16M3.5 15h16"/>',
  bookmark: '<path d="M6 4h12v16l-6-4.5L6 20z"/>',
  camera: '<rect x="3" y="7" width="12" height="10" rx="2"/><path d="M15 11l6-3.5v9L15 13z"/>',
  printer:
    '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 8h17M12 8v3M10 11h4l-2 2.2zM7.5 17h9"/>',
  expand: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  route:
    '<circle cx="6" cy="19" r="2.5"/><path d="M8.5 19H16a3.5 3.5 0 000-7H8a3.5 3.5 0 010-7h7.5"/><circle cx="18" cy="5" r="2.5"/>',
  car: '<path d="M4 16.5H3v-4.2l2.4-1L7.6 7h7.8l3 4.3 2.6 1v4.2h-1.5M9.5 16.5h5"/><circle cx="6.8" cy="16.8" r="2"/><circle cx="17.2" cy="16.8" r="2"/>',
  branch:
    '<circle cx="6" cy="5.5" r="2.5"/><circle cx="6" cy="18.5" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="M6 8v8M18 16v-6a4 4 0 00-4-4h-3M13.5 3L10.5 6l3 3"/>',
  bulb: '<path d="M9.2 16.5c0-.8-.3-1.3-.9-1.8a6 6 0 117.4 0c-.6.5-.9 1-.9 1.8zM9.8 19.5h4.4M10.8 22h2.4"/>',
  calendar:
    '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  image:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.75"/><path d="M4 18l5.5-5 3.5 3 3-2.5 5 4"/>',
  note: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5M9 12.5h7M9 16.5h5"/>',
  rss: '<path d="M5 5a14 14 0 0114 14M5 11a8 8 0 018 8"/><circle cx="6" cy="18" r="1.25"/>',
  cloud: '<path d="M7 18.5a4.25 4.25 0 01-.3-8.5 5.75 5.75 0 0111-.2A4.4 4.4 0 0117.5 18.5z"/>',
  inbox: '<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5.5l1.5 2.5h4l1.5-2.5H21"/>',
  chat: '<path d="M4 5h16v11h-9l-4 4v-4H4z"/><path d="M8 9h8M8 12.5h5"/>',
  music:
    '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  spacer: '<path d="M4 12h16M7.5 8.5L4 12l3.5 3.5M16.5 8.5L20 12l-3.5 3.5"/>',
  tv: '<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M8 3l4 4 4-4"/>',
  pause: '<path d="M8.5 6v12M15.5 6v12"/>',
  resume: '<path d="M8 5.5v13l10.5-6.5z"/>',
  'skip-back': '<path d="M18 6v12l-9-6z"/><path d="M6 6v12"/>',
  'skip-forward': '<path d="M6 6v12l9-6z"/><path d="M18 6v12"/>',
  remote:
    '<rect x="7" y="3" width="10" height="18" rx="3"/><circle cx="12" cy="8.5" r="2"/><path d="M10.5 14h3M10.5 17h3"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>',
  'chevron-up': '<path d="M6 15l6-6 6 6"/>',
};

/** <colony-icon name="settings" size="18"></colony-icon> or <colony-icon src="…">. */
export class ColonyIcon extends ColonyElement {
  static observedAttributes = ['name', 'src', 'size', 'label'];
  static override styles = `
    :host { display: inline-flex; width: var(--s); height: var(--s); flex: none; color: inherit; vertical-align: middle; }
    svg, img { width: 100%; height: 100%; }
    svg { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    img { object-fit: contain; }
  `;
  protected template() {
    this.style.setProperty('--s', `${Number(this.getAttribute('size') ?? 18)}px`);
    const label = this.getAttribute('label');
    if (label) {
      this.setAttribute('role', 'img');
      this.setAttribute('aria-label', label);
    } else {
      this.setAttribute('aria-hidden', 'true');
    }
    const src = this.getAttribute('src');
    if (src) return `<img src="${esc(src)}" alt="">`;
    const body = ICONS[this.getAttribute('name') ?? ''] ?? ICONS.info;
    return `<svg viewBox="0 0 24 24" part="svg">${body}</svg>`;
  }
}
