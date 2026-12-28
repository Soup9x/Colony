import { useTranslation } from 'react-i18next';
import { NavLink, matchPath, useLocation } from 'react-router';
import { useLogout, useMe } from './auth.js';
import { usePhone } from './TabBar.js';
import { getTheme, setTheme, useThemeTokens } from './theme.js';
import { useDropdown } from './useDropdown.js';

/** Under the user's name in the top bar: the remote, settings, light or dark, signing out. */
export function AccountMenu() {
  const { t } = useTranslation();
  const me = useMe();
  const logout = useLogout();
  const { pathname } = useLocation();
  const { open, setOpen, button, onKeyDown } = useDropdown('.account-menu');
  // Re-render when the mode or theme changes (this switch, admin edits, board overrides).
  useThemeTokens();
  const remote = !usePhone(); // phones have it in the tab bar
  const dark = getTheme() === 'dark';
  const user = me.data?.user;
  if (!user) return null;
  const isAdmin = user.role === 'admin';
  const active =
    matchPath({ path: '/settings', end: false }, pathname) !== null ||
    (remote && pathname === '/remote');

  return (
    <div className="account-menu" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className={active ? 'user-chip active' : 'user-chip'}
        aria-label={t('nav.account', { name: user.username })}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <colony-icon name="user" size={16}></colony-icon>
        <span>{user.username}</span>
        <colony-icon name="chevron-down" size={12}></colony-icon>
      </button>
      {open ? (
        <div className="nav-list account-list">
          <p className="account-who">
            <strong>{user.username}</strong>
            <span>{t(`users.roles.${user.role}`)}</span>
          </p>
          {/* Closing here too: the page may be the one already open. */}
          {remote ? (
            <NavLink to="/remote" onClick={() => setOpen(false)}>
              <colony-icon name="remote" size={16}></colony-icon>
              {t('nav.remote')}
            </NavLink>
          ) : null}
          {isAdmin ? (
            <NavLink to="/settings/general" onClick={() => setOpen(false)}>
              <colony-icon name="settings" size={16}></colony-icon>
              {t('nav.settings')}
            </NavLink>
          ) : null}
          <NavLink to="/settings/security" onClick={() => setOpen(false)}>
            <colony-icon name="shield" size={16}></colony-icon>
            {t('nav.security')}
          </NavLink>
          {/* Stays open, to see the change and to switch back. */}
          <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')}>
            <colony-icon name={dark ? 'sun' : 'moon'} size={16}></colony-icon>
            {t(dark ? 'nav.useLight' : 'nav.useDark')}
          </button>
          <button type="button" className="account-sign-out" onClick={() => void logout()}>
            <colony-icon name="logout" size={16}></colony-icon>
            {t('nav.signOut')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
