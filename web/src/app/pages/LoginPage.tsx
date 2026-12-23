import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { post, type Me, type SessionState } from '../api.js';
import { useMe, useRefreshSession } from '../auth.js';
import { sessionNote } from '../session.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';

export function LoginPage() {
  const { t } = useTranslation();
  const me = useMe();
  const refresh = useRefreshSession();
  const navigate = useNavigate();
  // A reload during the 2FA step lands here with a pending session: go straight to the code.
  const [step, setStep] = useState<'password' | 'code'>(
    me.data?.state === 'mfa_required' ? 'code' : 'password',
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const done = async () => {
    sessionNote.ended = false;
    await refresh();
    navigate('/', { replace: true });
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<Me>('/auth/login', { username, password });
      if (r.state === 'mfa_required') {
        await refresh(); // learn whether this account has passkeys
        setStep('code');
      } else await done();
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post<{ state: SessionState }>('/auth/2fa/verify', { code });
      await done();
    });
  };

  const usePasskey = () =>
    void run(async () => {
      const optionsJSON = await post<Parameters<typeof startAuthentication>[0]['optionsJSON']>(
        '/auth/2fa/passkey/options',
      );
      const response = await startAuthentication({ optionsJSON });
      await post<{ state: SessionState }>('/auth/2fa/passkey/verify', { response });
      await done();
    });
  const offerPasskey = (me.data?.user.passkeys ?? 0) > 0 && browserSupportsWebAuthn();

  return (
    <AuthLayout>
      {step === 'password' ? (
        <form className="colony-stack" onSubmit={submitPassword}>
          <h1>{t('login.title')}</h1>
          {sessionNote.ended ? (
            <div className="callout" role="status">
              <colony-icon name="clock" size={18}></colony-icon>
              <p>{t('login.ended')}</p>
            </div>
          ) : null}
          <Field
            label={t('login.username')}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            required
          />
          <Field
            label={t('login.password')}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <ErrorNote error={error} />
          <colony-button type="submit" variant="primary" loading={busy || undefined}>
            {t('login.submit')}
          </colony-button>
          <details className="help">
            <summary>{t('login.forgot')}</summary>
            <p>{t('login.forgotHelp')}</p>
            <pre>docker exec colony colony reset-admin</pre>
          </details>
        </form>
      ) : (
        <form className="colony-stack" onSubmit={submitCode}>
          <div>
            <h1>{t('login.codeTitle')}</h1>
            <p className="colony-muted">{t('login.codeIntro')}</p>
          </div>
          <Field
            label={t('login.code')}
            className="colony-code-input"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="text"
            autoComplete="one-time-code"
            autoFocus
            required
            hint={t('login.codeHint')}
          />
          <ErrorNote error={error} />
          <colony-button type="submit" variant="primary" loading={busy || undefined}>
            {t('login.verify')}
          </colony-button>
          {offerPasskey ? (
            <colony-button variant="ghost" disabled={busy || undefined} onClick={usePasskey}>
              <colony-icon name="key" size={14}></colony-icon>
              {t('login.usePasskey')}
            </colony-button>
          ) : null}
        </form>
      )}
    </AuthLayout>
  );
}
