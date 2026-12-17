import { useTranslation } from 'react-i18next';

/** Placeholder; step 1.8 replaces this with the board grid. */
export function DashboardPage() {
  const { t } = useTranslation();
  return (
    <main className="page">
      <h1>{t('nav.dashboard')}</h1>
    </main>
  );
}
