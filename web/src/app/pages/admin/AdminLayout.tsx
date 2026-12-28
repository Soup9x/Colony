import { useTranslation } from 'react-i18next';
import { Navigate, NavLink, Outlet } from 'react-router';
import { useMe } from '../../auth.js';
import { useCatalog } from './modules-common.js';
import { usePages } from '../ModuleRoutePage.js';
import './admin.css';

export function AdminLayout() {
  const { t } = useTranslation();
  const me = useMe();
  // Modules' admin-only tools (e.g. Apps → Add apps) live here, not in the top bar.
  const tools = (usePages().data?.items ?? []).filter((p) => p.nav && p.admin);
  const updates = useCatalog(me.data?.user.role === 'admin').data?.items.filter(
    (c) => c.updateAvailable,
  ).length;
  if (me.data && me.data.user.role !== 'admin') return <Navigate to="/" replace />;
  return (
    <main className="page admin-page">
      <h1>{t('admin.title')}</h1>
      <div className="settings-grid admin-grid">
        <nav className="settings-nav" aria-label={t('admin.title')}>
          <NavLink to="/admin/modules">
            <colony-icon name="box" size={16}></colony-icon>
            {t('admin.modules')}
          </NavLink>
          <NavLink to="/admin/marketplace">
            <colony-icon name="plus" size={16}></colony-icon>
            {t('admin.marketplace')}
            {updates ? (
              <colony-badge tone="accent" title={t('admin.market.updates', { count: updates })}>
                {updates}
              </colony-badge>
            ) : null}
          </NavLink>
          <NavLink to="/admin/integrations">
            <colony-icon name="link" size={16}></colony-icon>
            {t('admin.integrations')}
          </NavLink>
          <NavLink to="/admin/agents">
            <colony-icon name="terminal" size={16}></colony-icon>
            {t('admin.agents')}
          </NavLink>
          <NavLink to="/admin/alerts">
            <colony-icon name="alert" size={16}></colony-icon>
            {t('admin.alerts')}
          </NavLink>
          <NavLink to="/admin/automations">
            <colony-icon name="bolt" size={16}></colony-icon>
            {t('admin.automations')}
          </NavLink>
          <NavLink to="/admin/notifications">
            <colony-icon name="bell" size={16}></colony-icon>
            {t('admin.notifications')}
          </NavLink>
          <NavLink to="/admin/users">
            <colony-icon name="user" size={16}></colony-icon>
            {t('admin.users')}
          </NavLink>
          <NavLink to="/admin/sign-ins">
            <colony-icon name="shield" size={16}></colony-icon>
            {t('admin.signIns')}
          </NavLink>
          <NavLink to="/admin/appearance">
            <colony-icon name="sun" size={16}></colony-icon>
            {t('admin.appearance')}
          </NavLink>
          <NavLink to="/admin/jobs">
            <colony-icon name="clock" size={16}></colony-icon>
            {t('admin.jobs')}
          </NavLink>
          <NavLink to="/admin/activity">
            <colony-icon name="activity" size={16}></colony-icon>
            {t('admin.activity')}
          </NavLink>
          <NavLink to="/admin/updates">
            <colony-icon name="download" size={16}></colony-icon>
            {t('admin.updates')}
          </NavLink>
          <NavLink to="/admin/backups">
            <colony-icon name="history" size={16}></colony-icon>
            {t('admin.backups')}
          </NavLink>
          <NavLink to="/admin/api">
            <colony-icon name="key" size={16}></colony-icon>
            {t('admin.api')}
          </NavLink>
          <NavLink to="/admin/system">
            <colony-icon name="cpu" size={16}></colony-icon>
            {t('admin.system')}
          </NavLink>
          <NavLink to="/admin/about">
            <colony-icon name="info" size={16}></colony-icon>
            {t('admin.about')}
          </NavLink>
          {tools.length ? (
            <>
              <span className="settings-nav-group">{t('admin.fromModules')}</span>
              {tools.map((p) => (
                <NavLink key={p.key} to={`/admin/m/${p.moduleId}/${p.id}`}>
                  <colony-icon name={p.icon ?? 'box'} size={16}></colony-icon>
                  {p.title}
                </NavLink>
              ))}
            </>
          ) : null}
        </nav>
        <div className="admin-content">
          <Outlet />
        </div>
      </div>
    </main>
  );
}
