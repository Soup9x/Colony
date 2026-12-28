import { createBrowserRouter, Navigate } from 'react-router';
import { Gate } from './Gate.js';
import { Shell } from './Shell.js';
import { ActivityPage } from './pages/admin/ActivityPage.js';
import { AboutPage } from './pages/admin/AboutPage.js';
import { UpdatesPage } from './pages/admin/UpdatesPage.js';
import { AppearancePage } from './pages/admin/AppearancePage.js';
import { IntegrationsPage } from './pages/admin/IntegrationsPage.js';
import { AdminLayout } from './pages/admin/AdminLayout.js';
import { JobsPage } from './pages/admin/JobsPage.js';
import { ModulePage } from './pages/admin/ModulePage.js';
import { MarketplacePage } from './pages/admin/MarketplacePage.js';
import { ModulesPage } from './pages/admin/ModulesPage.js';
import { UsersPage } from './pages/admin/UsersPage.js';
import { AgentsPage } from './pages/admin/AgentsPage.js';
import { AlertsPage } from './pages/admin/AlertsPage.js';
import { AutomationsPage } from './pages/admin/AutomationsPage.js';
import { BackupsPage } from './pages/admin/BackupsPage.js';
import { SignInsPage } from './pages/admin/SignInsPage.js';
import { SystemPage } from './pages/admin/SystemPage.js';
import { ApiPage } from './pages/admin/ApiPage.js';
import { NotificationsPage } from './pages/admin/NotificationsPage.js';
import { DevicePage } from './pages/devices/DevicePage.js';
import { DevicesPage } from './pages/devices/DevicesPage.js';
import { BoardPage } from './pages/BoardPage.js';
import { BoardsPage } from './pages/BoardsPage.js';
import { KioskPage } from './pages/KioskPage.js';
import { RemotePage } from './pages/RemotePage.js';
import { PlaylistPage } from './pages/PlaylistPage.js';
import { ModuleRoutePage } from './pages/ModuleRoutePage.js';
import { LoginPage } from './pages/LoginPage.js';
import { PasswordPage } from './pages/PasswordPage.js';
import { GeneralSettings } from './pages/settings/GeneralSettings.js';
import { SecuritySettings } from './pages/settings/SecuritySettings.js';
import { SignInMethods } from './pages/settings/SignInMethods.js';
import { SettingsLayout } from './pages/settings/SettingsLayout.js';
import { SetupWizard } from './pages/setup/SetupWizard.js';
import { useMe } from './auth.js';

function SettingsIndex() {
  const me = useMe();
  return (
    <Navigate
      to={me.data?.user.role === 'admin' ? '/settings/general' : '/settings/security'}
      replace
    />
  );
}

export const router = createBrowserRouter([
  {
    path: '/design',
    lazy: async () => ({ Component: (await import('./pages/DesignPage.js')).DesignPage }),
  },
  // Public kiosk boards: signed out, no app chrome.
  { path: '/k/:slug', Component: KioskPage },
  {
    Component: Gate,
    children: [
      { path: '/setup', Component: SetupWizard },
      { path: '/login', Component: LoginPage },
      { path: '/account/password', Component: PasswordPage },
      {
        Component: Shell,
        children: [
          { index: true, Component: BoardPage },
          { path: '/b/:slug', Component: BoardPage },
          { path: '/boards', Component: BoardsPage },
          { path: '/remote', Component: RemotePage },
          { path: '/play/:id', Component: PlaylistPage },
          { path: '/m/:moduleId/:pageId', Component: ModuleRoutePage },
          { path: '/devices', Component: DevicesPage },
          { path: '/devices/:id', Component: DevicePage },
          {
            path: '/admin',
            Component: AdminLayout,
            children: [
              { index: true, element: <Navigate to="/admin/modules" replace /> },
              { path: 'modules', Component: ModulesPage },
              { path: 'modules/:id', Component: ModulePage },
              { path: 'marketplace', Component: MarketplacePage },
              { path: 'm/:moduleId/:pageId', element: <ModuleRoutePage embedded /> },
              { path: 'jobs', Component: JobsPage },
              { path: 'integrations', Component: IntegrationsPage },
              { path: 'agents', Component: AgentsPage },
              { path: 'alerts', Component: AlertsPage },
              { path: 'automations', Component: AutomationsPage },
              { path: 'notifications', Component: NotificationsPage },
              { path: 'appearance', Component: AppearancePage },
              { path: 'users', Component: UsersPage },
              { path: 'sign-ins', Component: SignInsPage },
              { path: 'activity', Component: ActivityPage },
              { path: 'updates', Component: UpdatesPage },
              { path: 'backups', Component: BackupsPage },
              { path: 'system', Component: SystemPage },
              { path: 'api', Component: ApiPage },
              { path: 'about', Component: AboutPage },
            ],
          },
          {
            path: '/settings',
            Component: SettingsLayout,
            children: [
              { index: true, Component: SettingsIndex },
              { path: 'general', Component: GeneralSettings },
              { path: 'security', Component: SecuritySettings },
              { path: 'sign-in', Component: SignInMethods },
            ],
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
