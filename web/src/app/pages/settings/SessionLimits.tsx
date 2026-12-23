import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { patch, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';

const HOUR = 60;
const DAY = 24 * HOUR;
const IDLE = [5, 15, 30, HOUR, 4 * HOUR, 12 * HOUR, DAY, 7 * DAY, 30 * DAY];
const MAX = [8 * HOUR, 12 * HOUR, DAY, 7 * DAY, 30 * DAY, 90 * DAY, 0];

/** When everyone's sessions end. A value set through the API shows too, next to the usual ones. */
export function SessionLimits({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const id = useId();
  const save = useMutation({
    mutationFn: (p: Partial<Settings>) => patch<Settings>('/settings', p),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  const label = (min: number) =>
    min === 0
      ? t('security.noLimit')
      : min % DAY === 0
        ? t('security.days', { count: min / DAY })
        : min % HOUR === 0
          ? t('security.hours', { count: min / HOUR })
          : t('security.minutes', { count: min });
  const options = (usual: number[], value: number) =>
    (usual.includes(value) ? usual : [value, ...usual]).map((min) => (
      <option key={min} value={min}>
        {label(min)}
      </option>
    ));
  const max = settings.sessionMaxHours * HOUR;
  return (
    <div className="colony-stack">
      <div className="field-pair">
        <div className="colony-field">
          <label htmlFor={`${id}-idle`}>{t('security.idle')}</label>
          <select
            id={`${id}-idle`}
            className="colony-select"
            value={settings.sessionIdleMinutes}
            disabled={save.isPending}
            onChange={(e) => save.mutate({ sessionIdleMinutes: Number(e.target.value) })}
          >
            {options(IDLE, settings.sessionIdleMinutes)}
          </select>
        </div>
        <div className="colony-field">
          <label htmlFor={`${id}-max`}>{t('security.max')}</label>
          <select
            id={`${id}-max`}
            className="colony-select"
            value={max}
            disabled={save.isPending}
            onChange={(e) => save.mutate({ sessionMaxHours: Number(e.target.value) / HOUR })}
          >
            {options(MAX, max)}
          </select>
        </div>
      </div>
      <small className="colony-muted">{t('security.limitsHint')}</small>
      <ErrorNote error={save.error} />
    </div>
  );
}
