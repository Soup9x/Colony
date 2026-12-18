import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { post } from '../api.js';
import { useMe, useRefreshSession } from '../auth.js';
import { AuthLayout } from '../components/AuthLayout.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';

/** Change password form; standalone when forced (after reset-admin), embedded in Security. */
export function PasswordForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const mismatch = confirm.length > 0 && confirm !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      await post('/auth/password', { currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setConfirm('');
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="colony-stack" onSubmit={submit}>
      <Field
        label={t('password.current')}
        type="password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        autoComplete="current-password"
        required
      />
      <Field
        label={t('password.new')}
        type="password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        autoComplete="new-password"
        minLength={10}
        hint={t('setup.admin.passwordHint', { min: 10 })}
        required
      />
      <Field
        label={t('password.confirm')}
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        autoComplete="new-password"
        error={mismatch ? t('setup.admin.mismatch') : null}
        required
      />
      <ErrorNote error={error} />
      <colony-button type="submit" variant="primary" loading={busy || undefined}>
        {t('password.save')}
      </colony-button>
    </form>
  );
}

export function PasswordPage() {
  const { t } = useTranslation();
  const me = useMe();
  const refresh = useRefreshSession();
  const navigate = useNavigate();
  return (
    <AuthLayout>
      <div className="colony-stack">
        <div>
          <h1>{t('password.forcedTitle')}</h1>
          <p className="colony-muted">
            {t('password.forcedIntro', { username: me.data?.user.username })}
          </p>
        </div>
        <PasswordForm
          onDone={async () => {
            await refresh();
            navigate('/', { replace: true });
          }}
        />
      </div>
    </AuthLayout>
  );
}
