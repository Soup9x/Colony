import type { Bang } from '../api.js';

/** `!key words` → the shortcut and the words, if `key` is a known shortcut. */
export function parseBang(query: string, bangs: Bang[]): { bang: Bang; words: string } | null {
  const m = /^!([a-z0-9]{1,10})(?:\s+(.*))?$/i.exec(query.trim());
  if (!m) return null;
  const bang = bangs.find((b) => b.key === m[1]!.toLowerCase());
  return bang ? { bang, words: (m[2] ?? '').trim() } : null;
}

export function bangUrl(bang: Bang, words: string): string {
  return bang.url.replaceAll('%s', encodeURIComponent(words));
}

export interface PageLink {
  id: string;
  /** i18n key of the title. */
  title: string;
  href: string;
  icon: string;
  admin?: boolean;
}

/** Places in the app itself, found by name. */
export const PAGES: PageLink[] = [
  { id: 'dashboard', title: 'nav.dashboard', href: '/', icon: 'grid' },
  { id: 'boards', title: 'nav.boards', href: '/boards', icon: 'layout' },
  { id: 'remote', title: 'nav.remote', href: '/remote', icon: 'remote' },
  { id: 'devices', title: 'nav.devices', href: '/devices', icon: 'server' },
  {
    id: 'general',
    title: 'search.pages.general',
    href: '/settings/general',
    icon: 'settings',
    admin: true,
  },
  { id: 'security', title: 'search.pages.security', href: '/settings/security', icon: 'shield' },
  { id: 'modules', title: 'admin.modules', href: '/admin/modules', icon: 'box', admin: true },
  {
    id: 'marketplace',
    title: 'admin.marketplace',
    href: '/admin/marketplace',
    icon: 'plus',
    admin: true,
  },
  {
    id: 'integrations',
    title: 'admin.integrations',
    href: '/admin/integrations',
    icon: 'link',
    admin: true,
  },
  { id: 'agents', title: 'admin.agents', href: '/admin/agents', icon: 'terminal', admin: true },
  { id: 'users', title: 'admin.users', href: '/admin/users', icon: 'user', admin: true },
  {
    id: 'sign-ins',
    title: 'admin.signIns',
    href: '/admin/sign-ins',
    icon: 'shield',
    admin: true,
  },
  {
    id: 'appearance',
    title: 'admin.appearance',
    href: '/admin/appearance',
    icon: 'sun',
    admin: true,
  },
  { id: 'jobs', title: 'admin.jobs', href: '/admin/jobs', icon: 'clock', admin: true },
  {
    id: 'activity',
    title: 'admin.activity',
    href: '/admin/activity',
    icon: 'activity',
    admin: true,
  },
];

/** Case-insensitive match on every word: "adm int" finds "Admin integrations". */
export function matches(query: string, ...texts: (string | undefined)[]): boolean {
  const hay = texts.filter(Boolean).join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}
