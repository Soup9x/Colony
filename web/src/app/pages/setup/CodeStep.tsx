import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';

export function CodeStep({ onNext }: { onNext: (code: string) => void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/setup/verify-code', { code });
      onNext(code);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="colony-stack" onSubmit={submit}>
      <div>
        <h1>{t('setup.code.title')}</h1>
        <p className="colony-muted">{t('setup.code.intro')}</p>
      </div>
      <Field
        label={t('setup.code.label')}
        className="colony-code-input"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder="XXXX-XXXX-XXXX"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        autoFocus
        required
      />
      <details className="help">
        <summary>{t('setup.code.whereSummary')}</summary>
        <p>{t('setup.code.whereInstaller')}</p>
        <pre>docker exec colony colony setup-code</pre>
        <p>{t('setup.code.whereLogs')}</p>
      </details>
      <ErrorNote error={error} />
      <colony-button type="submit" variant="primary" loading={busy || undefined}>
        {t('common.continue')}
      </colony-button>
    </form>
  );
}
