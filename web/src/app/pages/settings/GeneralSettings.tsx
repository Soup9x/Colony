import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, patch, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { PreferencesFields, type Preferences } from './PreferencesFields.js';

export function GeneralSettings() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  useEffect(() => {
    if (settings.data && !prefs) setPrefs(settings.data);
  }, [settings.data, prefs]);
  const save = useMutation({
    mutationFn: (p: Preferences) => patch<Settings>('/settings', p),
    onSuccess: (data) => qc.setQueryData(['settings'], data),
  });

  if (!prefs) return <ErrorNote error={settings.error} />;
  return (
    <colony-card heading={t('settings.general')}>
      <div className="colony-stack">
        <PreferencesFields value={prefs} onChange={setPrefs} />
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button
            variant="primary"
            loading={save.isPending || undefined}
            onClick={() => save.mutate(prefs)}
          >
            {t('common.save')}
          </colony-button>
          {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
        </div>
      </div>
    </colony-card>
  );
}
