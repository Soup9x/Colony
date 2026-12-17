import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { patch, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { PreferencesFields, browserDefaults } from '../settings/PreferencesFields.js';

export function PreferencesStep({ onNext }: { onNext: () => void }) {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState(browserDefaults());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await patch<Settings>('/settings', prefs);
      onNext();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <div className="colony-stack">
      <div>
        <h1>{t('setup.preferences.title')}</h1>
        <p className="colony-muted">{t('setup.preferences.intro')}</p>
      </div>
      <PreferencesFields value={prefs} onChange={setPrefs} />
      <ErrorNote error={error} />
      <div className="wizard-actions">
        <span />
        <colony-button variant="primary" loading={busy || undefined} onClick={save}>
          {t('common.continue')}
        </colony-button>
      </div>
    </div>
  );
}
