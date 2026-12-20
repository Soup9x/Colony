import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, patch, type Bang, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { PreferencesFields, type Preferences } from './PreferencesFields.js';

export function GeneralSettings() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  useEffect(() => {
    // Only the keys this card edits: the server refuses a save that carries any other setting.
    if (settings.data && !prefs) {
      const { timezone, timeFormat, dateFormat, temperatureUnit, dataUnit } = settings.data;
      setPrefs({ timezone, timeFormat, dateFormat, temperatureUnit, dataUnit });
    }
  }, [settings.data, prefs]);
  const save = useMutation({
    mutationFn: (p: Preferences) => patch<Settings>('/settings', p),
    onSuccess: (data) => qc.setQueryData(['settings'], data),
  });

  if (!prefs) return <ErrorNote error={settings.error} />;
  return (
    <div className="colony-stack">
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
      {settings.data ? <BangsCard bangs={settings.data.bangs} /> : null}
    </div>
  );
}

/** Ctrl/Cmd+K web shortcuts: `!key words` opens the URL with %s replaced by the words. */
function BangsCard({ bangs }: { bangs: Bang[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [rows, setRows] = useState<Bang[]>(bangs);
  const save = useMutation({
    mutationFn: () => patch<Settings>('/settings', { bangs: rows }),
    onSuccess: (data) => qc.setQueryData(['settings'], data),
  });
  const set = (i: number, p: Partial<Bang>) =>
    setRows((r) => r.map((b, j) => (j === i ? { ...b, ...p } : b)));
  return (
    <colony-card heading={t('settings.bangs.title')}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="colony-muted">{t('settings.bangs.hint')}</p>
        <div className="table-wrap">
          <table className="data-table bang-table">
            <thead>
              <tr>
                <th>{t('settings.bangs.key')}</th>
                <th>{t('settings.bangs.name')}</th>
                <th>{t('settings.bangs.url')}</th>
                <th className="end" />
              </tr>
            </thead>
            <tbody>
              {rows.map((b, i) => (
                <tr key={i}>
                  <td>
                    <input
                      className="colony-input"
                      aria-label={t('settings.bangs.keyN', { n: i + 1 })}
                      value={b.key}
                      maxLength={10}
                      onChange={(e) => set(i, { key: e.target.value.toLowerCase() })}
                    />
                  </td>
                  <td>
                    <input
                      className="colony-input"
                      aria-label={t('settings.bangs.nameN', { n: i + 1 })}
                      value={b.name}
                      maxLength={40}
                      onChange={(e) => set(i, { name: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="colony-input"
                      aria-label={t('settings.bangs.urlN', { n: i + 1 })}
                      value={b.url}
                      maxLength={500}
                      onChange={(e) => set(i, { url: e.target.value })}
                    />
                  </td>
                  <td className="end">
                    <colony-button
                      size="sm"
                      variant="ghost"
                      label={t('settings.bangs.remove', { key: b.key || i + 1 })}
                      onClick={() => setRows((r) => r.filter((_, j) => j !== i))}
                    >
                      <colony-icon name="trash" size={14}></colony-icon>
                    </colony-button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button
            size="sm"
            variant="ghost"
            onClick={() => setRows((r) => [...r, { key: '', name: '', url: 'https://' }])}
          >
            <colony-icon name="plus" size={14}></colony-icon> {t('settings.bangs.add')}
          </colony-button>
          <colony-button type="submit" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
        </div>
      </form>
    </colony-card>
  );
}
