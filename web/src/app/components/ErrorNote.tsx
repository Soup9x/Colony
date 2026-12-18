import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api.js';

/** Human text for an error: translated by code when we know it, the server's message otherwise. */
export function errorText(t: TFunction, err: unknown): string {
  if (err instanceof ApiError) {
    return t(`errors.${err.code}`, {
      defaultValue: err.message,
      message: err.message,
      seconds: err.retryAfter ?? 0,
    });
  }
  if (err instanceof TypeError) return t('errors.network');
  return err instanceof Error ? err.message : String(err);
}

export function ErrorNote({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <div className="error-note" role="alert">
      <colony-icon name="alert" size={16}></colony-icon>
      <span>{errorText(t, error)}</span>
    </div>
  );
}
