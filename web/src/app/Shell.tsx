import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useLogout, useMe } from './auth.js';
import { LiveBridge } from './components/LiveBridge.js';
import { CommandPalette, useCommandPalette } from './search/CommandPalette.js';
import { usePages } from './pages/ModuleRoutePage.js';
import { getTheme, setTheme, useThemeTokens } from './theme.js';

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

  return (
    <div className="shell">
      <header className="topbar colony-topbar">
        <NavLink to="/" className="brand">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>Colony</span>
        </NavLink>
        <nav className="topnav" aria-label={t('nav.main')}>
          <NavLink to="/" end>
            <colony-icon name="grid" size={16}></colony-icon>
            <span>{t('nav.dashboard')}</span>
          </NavLink>
          <NavLink to="/devices">
            <colony-icon name="server" size={16}></colony-icon>
            <span>{t('nav.devices')}</span>
          </NavLink>
          {(pages.data?.items ?? [])
            .filter((p) => p.nav)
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
          <span className="user-chip" title={me.data?.user.role}>
            <colony-icon name="user" size={14}></colony-icon>
            {me.data?.user.username}
          </span>
          <colony-button variant="ghost" size="sm" onClick={logout} label={t('nav.signOut')}>
            <colony-icon name="logout" size={16}></colony-icon>
            <span className="hide-sm">{t('nav.signOut')}</span>
          </colony-button>
        </div>
      </header>
      <Outlet />
      <LiveBridge />
      {palette ? <CommandPalette onClose={() => setPalette(false)} /> : null}
    </div>
  );
}
