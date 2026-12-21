import type { ReactNode } from 'react';

/** Centered card used by setup, sign-in and forced password change. */
export function AuthLayout({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className={`auth-layout ${wide ? 'wide' : ''}`}>
      <div className="auth-brand">
        <img src="/favicon.svg" alt="" width={64} height={64} />
        <span>Colony</span>
      </div>
      <colony-card className="auth-card">{children}</colony-card>
    </main>
  );
}
