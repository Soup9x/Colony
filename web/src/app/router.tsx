import { createBrowserRouter, Navigate } from 'react-router';
import { Gate } from './Gate.js';
import { Shell } from './Shell.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { PasswordPage } from './pages/PasswordPage.js';
import { GeneralSettings } from './pages/settings/GeneralSettings.js';
import { SecuritySettings } from './pages/settings/SecuritySettings.js';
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
  {
    Component: Gate,
    children: [
      { path: '/setup', Component: SetupWizard },
      { path: '/login', Component: LoginPage },
      { path: '/account/password', Component: PasswordPage },
      {
        Component: Shell,
        children: [
          { index: true, Component: DashboardPage },
          {
            path: '/settings',
            Component: SettingsLayout,
            children: [
              { index: true, Component: SettingsIndex },
              { path: 'general', Component: GeneralSettings },
              { path: 'security', Component: SecuritySettings },
            ],
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
