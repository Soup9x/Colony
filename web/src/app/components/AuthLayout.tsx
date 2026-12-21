import type { ReactNode } from 'react';
// Content-hashed, so a new logo shows straight after an update (no stale browser copy).
import logo from '../../assets/logo.svg';

/** Centered card used by setup, sign-in and forced password change. */
export function AuthLayout({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className={`auth-layout ${wide ? 'wide' : ''}`}>
      <div className="auth-brand">
        <img src={logo} alt="" width={64} height={64} />
        <span>Colony</span>
      </div>
      <colony-card className="auth-card">{children}</colony-card>
    </main>
  );
}
