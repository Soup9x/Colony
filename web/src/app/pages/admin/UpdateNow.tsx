import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useVersion, type UpdateView } from '../../updates.js';
import { useFormat } from '../../useFormat.js';

/**
 * "Update now" (published images with the updater running): a confirmation, the progress
 * while the updater replaces Colony (this page loses Colony for a minute and reconnects),
 * then how it ended.
 */
export function UpdateNowButton({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const target = v.result?.latestVersion;
  const install = useMutation({
    mutationFn: () => post<UpdateView>('/updates/install', { version: target }),
    onSuccess: (r) => {
      qc.setQueryData(['updates'], r);
      setConfirming(false);
    },
  });
  if (!v.install.available || !target) return null;
  return (
    <>
      <colony-button size="sm" variant="primary" onClick={() => setConfirming(true)}>
        {t('updates.now.button', { version: target })}
      </colony-button>
      {confirming ? (
        <colony-modal
          open
          heading={t('updates.now.confirmTitle', { version: target })}
          oncolony-close={() => setConfirming(false)}
        >
          <div className="colony-stack">
            <p>{t('updates.now.confirmBody', { from: v.build.version, version: target })}</p>
            <ul className="updates-list">
              <li>{t('updates.now.confirmBackup')}</li>
              <li>{t('updates.now.confirmRestart')}</li>
              <li>{t('updates.now.confirmRollback')}</li>
            </ul>
            <ErrorNote error={install.error} />
            <div className="colony-row">
              <colony-button
                variant="primary"
                loading={install.isPending || undefined}
                onClick={() => install.mutate()}
              >
                {t('updates.now.confirm')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
    </>
  );
}

/** Why there's no "Update now" for a newer release (a published-image install). */
export function UpdateNowUnavailable({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const reason = v.install.reason;
  if (v.build.installType !== 'release' || !v.result?.updateAvailable) return null;
  if (reason !== 'not_configured' && reason !== 'unreachable') return null;
  return (
    <p className="colony-hint">
      {t(`updates.now.unavailable.${reason}`, { detail: v.install.detail ?? '' })}
    </p>
  );
}

/** While an update runs. `away`: Colony doesn't answer (the updater is replacing it). */
export function UpdateProgress({ v, away }: { v: UpdateView; away: boolean }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const job = v.install.job;
  if (!job) return null;
  return (
    <colony-card heading={t('updates.now.progressTitle', { version: job.target })}>
      <div className="colony-stack" role="status" aria-live="polite">
        <p className="updates-status">
          <span className="spinner" aria-hidden="true"></span>
          <span>
            {away
              ? t('updates.now.away')
              : job.state === 'backing-up'
                ? t('updates.now.backingUp')
                : t('updates.now.installing')}
          </span>
        </p>
        {job.steps.length ? (
          <ol className="updates-list">
            {job.steps.map((s) => (
              <li key={s.at + s.state}>
                <span className="colony-muted">{fmt.dateTime(s.at)}</span> {s.message}
              </li>
            ))}
          </ol>
        ) : null}
        <p className="colony-hint">{t('updates.now.keepOpen')}</p>
      </div>
    </colony-card>
  );
}

/** How the last update ended (until dismissed), with the release notes when it worked. */
export function LastUpdate({ v, onChange }: { v: UpdateView; onChange: (v: UpdateView) => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const loaded = useVersion().data?.version;
  const dismiss = useMutation({
    mutationFn: () => post<UpdateView>('/updates/last/dismiss'),
    onSuccess: onChange,
  });
  const last = v.install.last;
  if (!last || last.seen || v.install.job) return null;
  // The page still runs the previous version's code: a reload loads the new one.
  const stale = loaded !== undefined && loaded !== v.build.version;
  const tone = last.result === 'updated' ? 'up' : 'down';
  return (
    <colony-card
      heading={t(`updates.now.result.${last.result}`, { from: last.from, version: last.target })}
      status={tone}
    >
      <div className="colony-stack">
        <p className="colony-muted">{fmt.dateTime(last.finishedAt)}</p>
        {stale ? (
          <div className="colony-row">
            <span>{t('updates.now.reloadHint', { version: v.build.version })}</span>
            <colony-button size="sm" variant="primary" onClick={() => window.location.reload()}>
              {t('updates.now.reload')}
            </colony-button>
          </div>
        ) : null}
        {last.result !== 'updated' ? (
          <>
            {last.error ? <p>{last.error}</p> : null}
            {last.result === 'rolled-back' ? (
              <p>{t('updates.now.rolledBackHint', { from: last.from })}</p>
            ) : (
              <p>{t('updates.now.failedHint', { backup: last.backup ?? '—' })}</p>
            )}
            {last.logs ? (
              <details>
                <summary>{t('updates.now.logs')}</summary>
                <pre className="command-block">{last.logs}</pre>
              </details>
            ) : null}
          </>
        ) : last.release ? (
          <>
            <p>
              <a href={last.release.url} target="_blank" rel="noopener noreferrer">
                {last.release.name || last.release.tag}
              </a>
            </p>
            {/* Release notes are Markdown; shown as written (no HTML from outside). */}
            <pre className="release-notes">{last.release.notes || t('updates.noNotes')}</pre>
          </>
        ) : null}
        <ErrorNote error={dismiss.error} />
        <div className="colony-row">
          <colony-button
            size="sm"
            variant="ghost"
            loading={dismiss.isPending || undefined}
            onClick={() => dismiss.mutate()}
          >
            {t('updates.now.dismiss')}
          </colony-button>
        </div>
      </div>
    </colony-card>
  );
}
