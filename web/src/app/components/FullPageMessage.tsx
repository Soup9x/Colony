import { useTranslation } from 'react-i18next';
import { errorText } from './ErrorNote.js';

export function FullPageMessage({
  loading,
  error,
  message,
}: {
  loading?: boolean;
  error?: unknown;
  /** Shown while loading instead of "Loading…" (e.g. that Colony is starting). */
  message?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="full-page-message" role={error ? 'alert' : 'status'}>
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      <p>{error ? errorText(t, error) : (message ?? t('app.loading'))}</p>
      {error ? (
        <colony-button onClick={() => window.location.reload()}>{t('common.retry')}</colony-button>
      ) : null}
    </div>
  );
}
