import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Settings } from '../../api.js';
import { SelectField } from '../../components/Field.js';

export type Preferences = Pick<
  Settings,
  'timezone' | 'timeFormat' | 'dateFormat' | 'temperatureUnit' | 'dataUnit'
>;

/** Sensible defaults from the browser: its time zone, and °F + 12h for US English. */
export function browserDefaults(): Preferences {
  const lang = navigator.language || 'en';
  const us = /^en-US/i.test(lang);
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    timeFormat: us ? '12h' : '24h',
    dateFormat: us ? 'MM/DD/YYYY' : /^de/i.test(lang) ? 'DD.MM.YYYY' : 'YYYY-MM-DD',
    temperatureUnit: us ? 'F' : 'C',
    dataUnit: 'iec',
  };
}

export function PreferencesFields({
  value,
  onChange,
}: {
  value: Preferences;
  onChange: (v: Preferences) => void;
}) {
  const { t } = useTranslation();
  const zones = useMemo(() => {
    const list =
      typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    return list.includes(value.timezone) ? list : [value.timezone, ...list];
  }, [value.timezone]);
  const set =
    <K extends keyof Preferences>(k: K) =>
    (v: string) =>
      onChange({ ...value, [k]: v as Preferences[K] });
  const now = new Date();
  const clock = (h12: boolean) =>
    now.toLocaleTimeString('en', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: h12,
      timeZone: value.timezone,
    });

  return (
    <div className="colony-stack">
      <SelectField
        label={t('prefs.timezone')}
        value={value.timezone}
        onChange={set('timezone')}
        options={zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
      />
      <div className="field-pair">
        <SelectField
          label={t('prefs.timeFormat')}
          value={value.timeFormat}
          onChange={set('timeFormat')}
          options={[
            { value: '24h', label: `24-hour (${clock(false)})` },
            { value: '12h', label: `12-hour (${clock(true)})` },
          ]}
        />
        <SelectField
          label={t('prefs.dateFormat')}
          value={value.dateFormat}
          onChange={set('dateFormat')}
          options={['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY'].map((f) => ({
            value: f,
            label: f,
          }))}
        />
      </div>
      <div className="field-pair">
        <SelectField
          label={t('prefs.temperature')}
          value={value.temperatureUnit}
          onChange={set('temperatureUnit')}
          options={[
            { value: 'C', label: t('prefs.celsius') },
            { value: 'F', label: t('prefs.fahrenheit') },
          ]}
        />
        <SelectField
          label={t('prefs.dataUnit')}
          value={value.dataUnit}
          onChange={set('dataUnit')}
          options={[
            { value: 'iec', label: t('prefs.iec') },
            { value: 'si', label: t('prefs.si') },
          ]}
        />
      </div>
    </div>
  );
}
