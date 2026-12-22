import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { put } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { useFormat } from '../useFormat.js';
import type { Agent, SpeedtestSchedule } from './data.js';

const EVERY = [1, 2, 3, 4, 6, 8, 12, 24, 48, 168];

/** Whether the times are at least an hour apart, around midnight too (the core checks it as well). */
export function anHourApart(times: string[]): boolean {
  const m = times.map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))).sort((a, b) => a - b);
  return m.length < 2 || m.every((v, i) => (i ? v - m[i - 1]! : v + 1440 - m.at(-1)!) >= 60);
}

/** The first free full hour after the last time, for the "Add a time" button. */
export function suggestTime(times: string[]): string {
  const start = times.length ? Number([...times].sort().at(-1)!.slice(0, 2)) + 1 : 3;
  for (let i = 0; i < 24; i++) {
    const t = `${String((start + i) % 24).padStart(2, '0')}:00`;
    if (!times.includes(t) && anHourApart([...times, t])) return t;
  }
  return '03:00';
}

const input = ({ enabled, mode, everyHours, times }: SpeedtestSchedule) => ({
  enabled,
  mode,
  everyHours,
  times,
});

/**
 * When this host's speed test runs, and for admins the buttons to pause and reschedule it.
 * Only for a host that has it turned on: that part happens on the host itself.
 */
export function SpeedtestControls({
  agent,
  schedule,
  admin,
}: {
  agent: Agent;
  schedule: SpeedtestSchedule;
  admin: boolean;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: (s: SpeedtestSchedule) => put(`/agents/${agent.id}/speedtest`, input(s)),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: ['agents'] });
    },
  });
  const when =
    schedule.mode === 'interval'
      ? t('agents.speedtest.every', { count: schedule.everyHours })
      : t('agents.speedtest.dailyAt', {
          times: schedule.times.join(', '),
          timezone: schedule.timezone,
        });
  const next = !schedule.enabled
    ? t('agents.speedtest.pausedHint')
    : schedule.running
      ? t('agents.speedtest.running')
      : schedule.nextAt
        ? t('agents.speedtest.next', { when: fmt.relative(schedule.nextAt) })
        : null;
  return (
    <>
      <small className="colony-muted">{[when, next].filter(Boolean).join(' · ')}</small>
      {admin ? (
        <div className="colony-row">
          <colony-button
            size="sm"
            loading={(save.isPending && !editing) || undefined}
            onClick={() => save.mutate({ ...schedule, enabled: !schedule.enabled })}
          >
            {t(schedule.enabled ? 'agents.speedtest.pause' : 'agents.speedtest.resume')}
          </colony-button>
          <colony-button
            size="sm"
            variant="ghost"
            onClick={() => {
              save.reset();
              setEditing(true);
            }}
          >
            {t('agents.speedtest.change')}
          </colony-button>
        </div>
      ) : null}
      {!editing ? <ErrorNote error={save.error} /> : null}
      {editing ? (
        <ScheduleDialog
          schedule={schedule}
          saving={save.isPending}
          error={save.error}
          onSave={(s) => save.mutate(s)}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}

function ScheduleDialog({
  schedule,
  saving,
  error,
  onSave,
  onClose,
}: {
  schedule: SpeedtestSchedule;
  saving: boolean;
  error: unknown;
  onSave: (s: SpeedtestSchedule) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState(schedule.mode);
  const [everyHours, setEveryHours] = useState(schedule.everyHours);
  const [times, setTimes] = useState(schedule.times.length ? schedule.times : ['03:00']);
  const problem =
    mode !== 'times'
      ? null
      : times.some((x) => !x)
        ? t('agents.speedtest.emptyTime')
        : !anHourApart(times)
          ? t('agents.speedtest.tooClose')
          : null;
  const runs = mode === 'times' ? times.length : 24 / everyHours;
  const gb = Math.max(0.1, Math.round(runs * 3.5) / 10);
  const setTime = (i: number, v: string) => setTimes(times.map((x, j) => (j === i ? v : x)));
  return (
    <colony-modal open heading={t('agents.speedtest.title')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem)
            onSave({ ...schedule, mode, everyHours, times: mode === 'times' ? times : [] });
        }}
      >
        <label className="check">
          <input
            type="radio"
            name="mode"
            checked={mode === 'interval'}
            onChange={() => setMode('interval')}
          />
          <span>{t('agents.speedtest.modeInterval')}</span>
        </label>
        {mode === 'interval' ? (
          <select
            className="colony-input"
            aria-label={t('agents.speedtest.modeInterval')}
            value={everyHours}
            onChange={(e) => setEveryHours(Number(e.target.value))}
          >
            {[...new Set([...EVERY, everyHours])]
              .sort((a, b) => a - b)
              .map((h) => (
                <option key={h} value={h}>
                  {t('agents.speedtest.every', { count: h })}
                </option>
              ))}
          </select>
        ) : null}
        <label className="check">
          <input
            type="radio"
            name="mode"
            checked={mode === 'times'}
            onChange={() => setMode('times')}
          />
          <span>{t('agents.speedtest.modeTimes')}</span>
        </label>
        {mode === 'times' ? (
          <div className="colony-stack">
            {times.map((x, i) => (
              <div key={i} className="colony-row">
                <input
                  type="time"
                  className="colony-input speedtest-time"
                  aria-label={t('agents.speedtest.time', { number: i + 1 })}
                  value={x}
                  onChange={(e) => setTime(i, e.target.value)}
                />
                {times.length > 1 ? (
                  <colony-button
                    size="sm"
                    variant="ghost"
                    onClick={() => setTimes(times.filter((_, j) => j !== i))}
                  >
                    {t('agents.speedtest.removeTime')}
                  </colony-button>
                ) : null}
              </div>
            ))}
            <div>
              <colony-button
                size="sm"
                disabled={times.length >= 24 || undefined}
                onClick={() => setTimes([...times, suggestTime(times)])}
              >
                {t('agents.speedtest.addTime')}
              </colony-button>
            </div>
            <small className="colony-muted">
              {t('agents.speedtest.timezone', { timezone: schedule.timezone })}
            </small>
          </div>
        ) : null}
        <small className="colony-muted">{t('agents.speedtest.data', { gb })}</small>
        {problem ? <small className="colony-error">{problem}</small> : null}
        <ErrorNote error={error} />
        <div className="colony-row">
          <colony-button
            type="submit"
            variant="primary"
            loading={saving || undefined}
            disabled={Boolean(problem) || undefined}
          >
            {t('common.save')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
