import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useLogout, useMe } from './auth.js';
import { LiveBridge } from './components/LiveBridge.js';
import { CommandPalette, useCommandPalette } from './search/CommandPalette.js';
import { FullScreenBar, useFullScreen } from './fullScreen.js';
import { usePages } from './pages/ModuleRoutePage.js';
import { getTheme, setTheme, useThemeTokens } from './theme.js';
import { useFormat } from './useFormat.js';
import { useUpdates, useVersion, versionLabel, type UpdateView } from './updates.js';
// Content-hashed, so a new logo shows straight after an update (no stale browser copy).
import logo from '../assets/logo.svg';

/** Signed-in chrome: top bar with navigation, theme toggle and the user menu. */
export function Shell() {
  const { t } = useTranslation();
  const me = useMe();
  const logout = useLogout();
  // Re-render when the mode or theme changes (toggle, admin edits, board overrides).
  useThemeTokens();
  const [palette, setPalette] = useCommandPalette();
  const pages = usePages();
  const theme = getTheme();
  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');
  const updates = useUpdates(); // admins only
  const version = useVersion();
  const fmt = useFormat();
  const { full } = useFullScreen();

  return (
    <div className={full ? 'shell is-full-screen' : 'shell'}>
      <header className="topbar colony-topbar">
        <NavLink to="/" className="brand">
          <img src={logo} alt="" width={26} height={26} />
          <span>Colony</span>
        </NavLink>
        <nav className="topnav" aria-label={t('nav.main')}>
          <NavLink to="/" end>
            <colony-icon name="grid" size={16}></colony-icon>
            <span>{t('nav.dashboard')}</span>
          </NavLink>
          <NavLink to="/boards">
            <colony-icon name="layout" size={16}></colony-icon>
            <span>{t('nav.boards')}</span>
          </NavLink>
          <NavLink to="/devices">
            <colony-icon name="server" size={16}></colony-icon>
            <span>{t('nav.devices')}</span>
          </NavLink>
          {(pages.data?.items ?? [])
            .filter((p) => p.nav && !p.admin)
            .map((p) => (
              <NavLink key={p.key} to={`/m/${p.moduleId}/${p.id}`}>
                <colony-icon name={p.icon ?? 'box'} size={16}></colony-icon>
                <span>{p.title}</span>
              </NavLink>
            ))}
          {me.data?.user.role === 'admin' ? (
            <NavLink to="/admin">
              <colony-icon name="box" size={16}></colony-icon>
              <span>{t('nav.admin')}</span>
            </NavLink>
          ) : null}
          <NavLink to="/settings">
            <colony-icon name="settings" size={16}></colony-icon>
            <span>{t('nav.settings')}</span>
          </NavLink>
        </nav>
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
          <colony-button
            variant="ghost"
            size="sm"
            onClick={toggleTheme}
            title={t('nav.toggleTheme')}
            label={t('nav.toggleTheme')}
          >
            <colony-icon name={theme === 'dark' ? 'sun' : 'moon'} size={16}></colony-icon>
          </colony-button>
          <NavLink to="/settings/security" className="user-chip" title={t('nav.account')}>
            <colony-icon name="user" size={14}></colony-icon>
            {me.data?.user.username}
          </NavLink>
          <colony-button variant="ghost" size="sm" onClick={logout} label={t('nav.signOut')}>
            <colony-icon name="logout" size={16}></colony-icon>
            <span className="hide-sm">{t('nav.signOut')}</span>
          </colony-button>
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
      <FullScreenBar />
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
