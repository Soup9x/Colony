import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useVersion, type UpdateView } from '../../updates.js';
import { useFormat } from '../../useFormat.js';

/** A commit as people read it (abc1234); versions stay as they are. */
export const shortRef = (v: string) => (/^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : v);

/**
 * "Update now" (the updater running): a confirmation, the progress while the updater
 * replaces Colony (this page loses Colony for a minute and reconnects), then how it ended.
 * A published image goes to the newer release; a build from a clone to the newest commit on
 * main, which the updater fetches into the clone and builds.
 */
export function UpdateNowButton({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const source = v.result?.kind === 'commits';
  const target = source ? v.result?.latest?.sha : v.result?.latestVersion;
  const from = source ? (v.build.sha ?? '') : v.build.version;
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
        {source
          ? t('updates.now.buttonCommits', { count: v.result?.behindBy ?? 0 })
          : t('updates.now.button', { version: target })}
      </colony-button>
      {confirming ? (
        <colony-modal
          open
          heading={
            source
              ? t('updates.now.confirmTitleCommits')
              : t('updates.now.confirmTitle', { version: target })
          }
          oncolony-close={() => setConfirming(false)}
        >
          <div className="colony-stack">
            <p>
              {t('updates.now.confirmBody', { from: shortRef(from), version: shortRef(target) })}
            </p>
            <ul className="updates-list">
              <li>{t('updates.now.confirmBackup')}</li>
              {source ? <li>{t('updates.now.confirmBuild')}</li> : null}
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

const EXPLAINED = [
  'not_configured',
  'unreachable',
  'source_unknown',
  'not_main',
  'dirty',
  'diverged',
];

/** Why there's no "Update now" although there is something newer. */
export function UpdateNowUnavailable({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const reason = v.install.reason;
  const type = v.build.installType;
  if ((type !== 'release' && type !== 'local') || !v.result?.updateAvailable) return null;
  if (!reason || !EXPLAINED.includes(reason)) return null;
  // A build from a clone without the updater: re-running the installer once sets it up.
  const key = reason === 'not_configured' && type === 'local' ? 'not_configured_local' : reason;
  return (
    <p className="colony-hint">
      {t(`updates.now.unavailable.${key}`, {
        detail: v.install.detail ?? '',
        dir: v.build.sourceDir ?? '',
      })}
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
    <colony-card heading={t('updates.now.progressTitle', { version: shortRef(job.target) })}>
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
        {!away && v.install.reason === 'unreachable' ? (
          <p className="colony-hint updates-warning" role="alert">
            {t('updates.now.updaterSilent', { detail: v.install.detail ?? '' })}
          </p>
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
  const loaded = useVersion().data;
  const dismiss = useMutation({
    mutationFn: () => post<UpdateView>('/updates/last/dismiss'),
    onSuccess: onChange,
  });
  const last = v.install.last;
  if (!last || last.seen || v.install.job) return null;
  // The page still runs the previous version's code: a reload loads the new one.
  // By commit as well: every build from a clone has the same version number.
  const stale =
    loaded !== undefined && (loaded.version !== v.build.version || loaded.sha !== v.build.sha);
  const tone = last.result === 'updated' ? 'up' : 'down';
  return (
    <colony-card
      heading={t(`updates.now.result.${last.result}`, {
        from: shortRef(last.from),
        version: shortRef(last.target),
      })}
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
        {last.result === 'updated' && last.changes?.length ? (
          <ul className="updates-list">
            {last.changes.map((c) => (
              <li key={c.url}>
                <a href={c.url} target="_blank" rel="noopener noreferrer">
                  {c.title}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
        {last.result !== 'updated' ? (
          <>
            {last.error ? <p>{last.error}</p> : null}
            {last.result === 'rolled-back' ? (
              <p>{t('updates.now.rolledBackHint', { from: shortRef(last.from) })}</p>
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
