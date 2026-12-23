import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useMe } from '../../auth.js';

export function SettingsLayout() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  return (
    <main className="page settings-page">
      <h1>{t('settings.title')}</h1>
      <div className="settings-grid">
        <nav className="settings-nav" aria-label={t('settings.title')}>
          {isAdmin ? <NavLink to="/settings/general">{t('settings.general')}</NavLink> : null}
          <NavLink to="/settings/security">{t('settings.security')}</NavLink>
          {isAdmin ? <NavLink to="/settings/sign-in">{t('settings.signIn')}</NavLink> : null}
        </nav>
        <div className="settings-content">
          <Outlet />
        </div>
      </div>
    </main>
  );
}
