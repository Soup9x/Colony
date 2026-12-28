import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { AccountMenu } from './AccountMenu.js';
import { useMe } from './auth.js';
import { LiveBridge } from './components/LiveBridge.js';
import { CommandPalette, useCommandPalette } from './search/CommandPalette.js';
import { FullScreenBar, useFullScreen } from './fullScreen.js';
import { usePages } from './pages/ModuleRoutePage.js';
import { ScreenBridge } from './screen.js';
import { TabBar, usePhone } from './TabBar.js';
import { TopNav, type NavItem } from './TopNav.js';
import { useFormat } from './useFormat.js';
import { useUpdates, useVersion, versionLabel, type UpdateView } from './updates.js';
// Content-hashed, so a new logo shows straight after an update (no stale browser copy).
import logo from '../assets/logo.svg';

/** Signed-in chrome: top bar with navigation and the account menu; on phones, a tab bar below. */
export function Shell() {
  const { t } = useTranslation();
  const me = useMe();
  const [palette, setPalette] = useCommandPalette();
  const pages = usePages();
  const updates = useUpdates(); // admins only
  const version = useVersion();
  const fmt = useFormat();
  const { full } = useFullScreen();
  const phone = usePhone();
  const tabs: NavItem[] = [
    { to: '/', label: t('nav.dashboard'), icon: 'grid', end: true },
    { to: '/boards', label: t('nav.boards'), icon: 'layout' },
    // Made for a phone; wider windows have it in the account menu.
    ...(phone ? [{ to: '/remote', label: t('nav.remote'), icon: 'remote' }] : []),
    { to: '/devices', label: t('nav.devices'), icon: 'server' },
    ...(pages.data?.items ?? [])
      .filter((p) => p.nav && !p.admin)
      .map((p) => ({ to: `/m/${p.moduleId}/${p.id}`, label: p.title, icon: p.icon ?? 'box' })),
    ...(me.data?.user.role === 'admin'
      ? [{ to: '/admin', label: t('nav.admin'), icon: 'box' }]
      : []),
  ];

  return (
    <div className={full ? 'shell is-full-screen' : phone ? 'shell has-tabbar' : 'shell'}>
      <header className="topbar colony-topbar">
        <NavLink to="/" className="brand">
          <img src={logo} alt="" width={26} height={26} />
          <span>Colony</span>
        </NavLink>
        {phone ? null : <TopNav items={tabs} />}
        <div className="topbar-end">
          <UpdateBadge v={updates.data} />
          <button
            type="button"
            className="search-trigger"
            aria-label={t('search.open')}
            aria-keyshortcuts="Control+K Meta+K"
            onClick={() => setPalette(true)}
          >
            <colony-icon name="search" size={14}></colony-icon>
            <span>{t('search.button')}</span>
            <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          <AccountMenu />
        </div>
      </header>
      <Outlet />
      {version.data ? (
        <footer className="app-footer">
          <span>Colony {versionLabel(version.data, t, (d) => fmt.date(d))}</span>
          {version.data.shortSha ? (
            <>
              {' · '}
              {version.data.commitUrl ? (
                <a
                  href={version.data.commitUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('about.commitTitle', { sha: version.data.sha })}
                >
                  <code>{version.data.shortSha}</code>
                </a>
              ) : (
                <code>{version.data.shortSha}</code>
              )}
            </>
          ) : null}
        </footer>
      ) : null}
      {phone && !full ? <TabBar items={tabs} /> : null}
      <FullScreenBar />
      <ScreenBridge />
      <LiveBridge />
      {palette ? <CommandPalette onClose={() => setPalette(false)} /> : null}
    </div>
  );
}

/** Top bar, admins: an update running, how the last one ended (until dismissed), or a newer version. */
function UpdateBadge({ v }: { v: UpdateView | undefined }) {
  const { t } = useTranslation();
  if (!v) return null;
  const last = v.install.last;
  const [text, title] = v.install.job
    ? [
        t('updates.badgeUpdating', { version: v.install.job.target }),
        t('updates.badgeUpdatingTitle'),
      ]
    : last && !last.seen
      ? [
          t(`updates.badgeResult.${last.result}`, { version: last.target }),
          t('updates.badgeResultTitle'),
        ]
      : v.updateAvailable
        ? [t('updates.badge'), t('updates.badgeTitle')]
        : [null, null];
  if (!text) return null;
  const failed = !v.install.job && last && !last.seen && last.result !== 'updated';
  return (
    <NavLink
      to="/admin/updates"
      className={failed ? 'update-badge update-badge-alert' : 'update-badge'}
      title={title ?? undefined}
    >
      <colony-icon name={failed ? 'alert' : 'download'} size={14}></colony-icon>
      <span>{text}</span>
    </NavLink>
  );
}
