/** The categories modules are listed under, in the order they are shown. */
export const CATEGORIES = [
  'daily',
  'servers',
  'network',
  'home',
  'media',
  'code',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Where each official module belongs. Any other module goes under "Other". */
const MODULES: Record<string, Category> = {
  amp: 'media',
  apps: 'daily',
  attention: 'daily',
  bambu: 'home',
  brief: 'daily',
  'claude-code': 'code',
  cloudflare: 'network',
  commute: 'home',
  disks: 'servers',
  docker: 'servers',
  essentials: 'daily',
  ford: 'home',
  github: 'code',
  'home-assistant': 'home',
  hosts: 'servers',
  'local-ai': 'code',
  markets: 'daily',
  media: 'media',
  news: 'daily',
  palworld: 'media',
  pitwall: 'daily',
  planner: 'daily',
  playtime: 'media',
  pulse: 'servers',
  riskwatch: 'media',
  'severe-weather': 'daily',
  speedtest: 'network',
  spotify: 'media',
  steam: 'media',
  stratum: 'network',
  tailscale: 'network',
  unifi: 'network',
  ups: 'servers',
  vms: 'servers',
  xbox: 'media',
};

export const moduleCategory = (moduleId: string): Category =>
  Object.hasOwn(MODULES, moduleId) ? MODULES[moduleId]! : 'other';

/** Items by category, in the order above; empty categories are left out. */
export function byCategory<T extends { id: string }>(items: T[]): { key: Category; items: T[] }[] {
  return CATEGORIES.map((key) => ({
    key,
    items: items.filter((i) => moduleCategory(i.id) === key),
  })).filter((c) => c.items.length);
}
