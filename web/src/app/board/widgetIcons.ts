/**
 * Glyphs (design-system `<colony-icon>` names) for the official modules and their widgets in
 * the widget picker. Anything not listed gets its module's glyph, or a generic one.
 */
const MODULES: Record<string, string> = {
  apps: 'grid',
  attention: 'shield',
  disks: 'hard-drive',
  docker: 'box',
  essentials: 'layout',
  hosts: 'server',
  'local-ai': 'chat',
  media: 'film',
  pulse: 'activity',
  riskwatch: 'eye',
  speedtest: 'gauge',
  spotify: 'music',
  stratum: 'network',
  unifi: 'wifi',
  ups: 'battery',
};

const WIDGETS: Record<string, string> = {
  'apps.tile': 'external',
  'disks.pools': 'layers',
  'disks.temperature': 'thermometer',
  'docker.summary': 'hash',
  'essentials.bookmarks': 'bookmark',
  'essentials.calendar': 'calendar',
  'essentials.clock': 'clock',
  'essentials.iframe': 'globe',
  'essentials.image': 'image',
  'essentials.notes': 'note',
  'essentials.rss': 'rss',
  'essentials.search': 'search',
  'essentials.spacer': 'spacer',
  'essentials.weather': 'cloud',
  'hosts.host': 'cpu',
  'media.alerts': 'shield',
  'media.history': 'history',
  'media.indexers': 'search',
  'media.library': 'film',
  'media.popular': 'chart',
  'media.queue': 'download',
  'media.requests': 'inbox',
  'media.streams': 'play',
  'media.upcoming': 'calendar',
  'pulse.monitor': 'chart',
  'riskwatch.games': 'play',
  'riskwatch.redzone': 'monitor',
  'riskwatch.scoreboard': 'layout',
  'riskwatch.server': 'server',
  'riskwatch.watching': 'user',
  'speedtest.history': 'chart',
  'stratum.devices': 'router',
  'stratum.inventory': 'layers',
  'stratum.ports': 'grid',
  'stratum.restarts': 'refresh',
  'stratum.sites': 'home',
  'stratum.wireless': 'wifi',
  'unifi.clients': 'user',
  'unifi.devices': 'router',
  'ups.history': 'chart',
};

export const moduleIcon = (moduleId: string) => MODULES[moduleId] ?? 'box';
export const widgetIcon = (w: { key: string; moduleId: string }) =>
  WIDGETS[w.key] ?? MODULES[w.moduleId] ?? 'grid';
