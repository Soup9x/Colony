import { Navigate, Outlet, useLocation } from 'react-router';
import { useMe, useSetupStatus } from './auth.js';
import { AppearanceBridge } from './components/AppearanceBridge.js';
import { FullPageMessage } from './components/FullPageMessage.js';

/**
 * Decides where a visitor belongs before any page renders:
 *   no admin yet          → /setup
 *   signed out            → /login
 *   owes a 2FA code       → /login (second step)
 *   must change password  → /account/password
 *   must enroll in 2FA    → /settings/security
 *   admin, wizard pending → /setup (resumes at the recovery kit)
 */
export function Gate() {
  return (
    <>
      <AppearanceBridge />
      <Route />
    </>
  );
}

function Route() {
  const setup = useSetupStatus();
  const me = useMe();
  const { pathname } = useLocation();

  if (setup.isPending || me.isPending) return <FullPageMessage loading />;
  if (setup.isError || me.isError) return <FullPageMessage error={setup.error ?? me.error} />;

  const go = (to: string) => (pathname.startsWith(to) ? <Outlet /> : <Navigate to={to} replace />);
  const s = setup.data;
  const m = me.data;

  if (!s.setupComplete) return go('/setup');
  if (!m || m.state === 'mfa_required') return go('/login');
  if (m.state === 'password_change') return go('/account/password');
  if (m.state === 'mfa_enroll') return go('/settings/security');
  if (m.user.role === 'admin' && !s.wizardComplete) return go('/setup');
  if (pathname.startsWith('/setup') || pathname.startsWith('/login'))
    return <Navigate to="/" replace />;
  return <Outlet />;
}
