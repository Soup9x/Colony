import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';

const MIN = 10;

export function AdminStep({
  code,
  onBack,
  onNext,
}: {
  code: string;
  onBack: () => void;
  onNext: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const tooShort = password.length > 0 && password.length < MIN;
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (password.length < MIN || password !== confirm) return;
    setBusy(true);
    setError(null);
    try {
      await post('/setup/admin', { code, username, password });
      await onNext();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <form className="colony-stack" onSubmit={submit}>
      <div>
        <h1>{t('setup.admin.title')}</h1>
        <p className="colony-muted">{t('setup.admin.intro')}</p>
      </div>
      <Field
        label={t('setup.admin.username')}
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        minLength={3}
        maxLength={32}
        pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}"
        hint={t('setup.admin.usernameHint')}
        required
      />
      <Field
        label={t('setup.admin.password')}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password"
        hint={t('setup.admin.passwordHint', { min: MIN })}
        error={touched && tooShort ? t('setup.admin.passwordShort', { min: MIN }) : null}
        autoFocus
        required
      />
      <Field
        label={t('setup.admin.confirm')}
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        autoComplete="new-password"
        error={touched && mismatch ? t('setup.admin.mismatch') : null}
        required
      />
      <ErrorNote error={error} />
      <div className="wizard-actions">
        <colony-button variant="ghost" onClick={onBack}>
          {t('common.back')}
        </colony-button>
        <colony-button type="submit" variant="primary" loading={busy || undefined}>
          {t('setup.admin.create')}
        </colony-button>
      </div>
    </form>
  );
}
