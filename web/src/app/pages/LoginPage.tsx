import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { post, type Me, type SessionState } from '../api.js';
import { useMe, useRefreshSession, useSignInOptions } from '../auth.js';
import { sessionNote } from '../session.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field, SelectField } from '../components/Field.js';

/** Where the password in the form is checked. Remembered per browser. */
type Account = 'colony' | 'ldap' | 'radius';
const ACCOUNT_KEY = 'colony.signInWith';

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
  const options = useSignInOptions();
  const [picked, setPicked] = useState(() => localStorage.getItem(ACCOUNT_KEY));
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

  const directories = (['ldap', 'radius'] as const).filter((m) => options.data?.[m]);
  // A method that was turned off since falls back to the Colony password.
  const account: Account = directories.find((m) => m === picked) ?? 'colony';
  const access = options.data?.access ?? null;

  const enter = (signIn: () => Promise<Me>) =>
    run(async () => {
      const r = await signIn();
      if (r.state === 'mfa_required') {
        await refresh(); // learn whether this account has passkeys
        setStep('code');
      } else await done();
    });

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    localStorage.setItem(ACCOUNT_KEY, account);
    void enter(() =>
      account === 'colony'
        ? post<Me>('/auth/login', { username, password })
        : post<Me>('/auth/directory', { method: account, username, password }),
    );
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
          {access && 'email' in access ? (
            <>
              <colony-button
                variant="primary"
                loading={busy || undefined}
                onClick={() => void enter(() => post<Me>('/auth/access'))}
              >
                {t('login.continueAs', { email: access.email })}
              </colony-button>
              <span className="colony-muted">{t('login.orPassword')}</span>
            </>
          ) : access ? (
            <span className="colony-muted">{t('login.accessProblem')}</span>
          ) : null}
          {directories.length ? (
            <SelectField
              label={t('login.account')}
              value={account}
              onChange={setPicked}
              options={(['colony', ...directories] as const).map((a) => ({
                value: a,
                label: t(`login.accounts.${a}`),
              }))}
            />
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
          <colony-button
            type="submit"
            variant={access && 'email' in access ? 'secondary' : 'primary'}
            loading={busy || undefined}
          >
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
