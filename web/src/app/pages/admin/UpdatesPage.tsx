import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, patch, post, put } from '../../api.js';
import { CopyButton } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useUpdates, type UpdateView } from '../../updates.js';
import { useFormat } from '../../useFormat.js';
import { UpdateHistory } from './UpdateHistory.js';
import { LastUpdate, UpdateNowButton, UpdateNowUnavailable, UpdateProgress } from './UpdateNow.js';

const INTERVALS = [0, 1, 6, 12, 24, 168];
/** docs/INSTALL.md "Back up the database": the same command. */
const BACKUP =
  'docker exec colony-db sh -c \'pg_dumpall -U "$POSTGRES_USER"\' > ~/colony-backup-$(date +%F).sql';

/** Admin → Updates: is there a newer Colony, what's in it, and how to upgrade this install. */
export function UpdatesPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const updates = useUpdates();
  const set = (v: UpdateView) => qc.setQueryData(['updates'], v);
  const check = useMutation({
    mutationFn: () => post<UpdateView>('/updates/check'),
    onSuccess: set,
  });
  const v = updates.data;
  // During an update Colony goes away for a while: that's expected, not an error to show.
  const away = Boolean(v?.install.job && updates.isError);

  return (
    <div className="colony-stack updates-page">
      {v ? <UpdateProgress v={v} away={away} /> : null}
      {v ? <LastUpdate v={v} onChange={set} /> : null}
      <colony-card heading={t('updates.title')}>
        <div className="colony-stack">
          <ErrorNote error={(away ? null : updates.error) ?? check.error} />
          {v ? (
            <>
              <Summary v={v} />
              <UpdateNowUnavailable v={v} />
              <div className="colony-row">
                <UpdateNowButton v={v} />
                <colony-button
                  size="sm"
                  loading={check.isPending || v.checking || undefined}
                  onClick={() => check.mutate()}
                >
                  {t('updates.checkNow')}
                </colony-button>
              </div>
            </>
          ) : null}
        </div>
      </colony-card>
      {v?.result?.updateAvailable ? <WhatsNew v={v} /> : null}
      {v ? <HowToUpgrade v={v} /> : null}
      {v ? <UpdateHistory repo={v.build.repo} /> : null}
      {v ? <CheckSettings v={v} onSaved={set} /> : null}
    </div>
  );
}

function Summary({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const r = v.result;
  const b = v.build;
  return (
    <>
      <p className="updates-status" role="status">
        {r ? (
          r.updateAvailable ? (
            <colony-badge tone="accent">
              {r.kind === 'commits'
                ? t('updates.behind', { count: r.behindBy ?? 0 })
                : t('updates.newVersion', { version: r.latestVersion })}
            </colony-badge>
          ) : (
            <colony-badge tone="up">{t('updates.upToDate')}</colony-badge>
          )
        ) : v.error ? (
          <colony-badge tone="degraded">{t('updates.couldNotCheck')}</colony-badge>
        ) : (
          <colony-badge tone="neutral">{t('updates.notChecked')}</colony-badge>
        )}
        {v.attemptAt ? (
          <span className="colony-muted">
            {t('updates.lastChecked', { when: fmt.relative(v.attemptAt) })}
          </span>
        ) : null}
      </p>
      {v.error ? (
        <div className="updates-error">
          <p className="colony-error">
            {t(`updates.error.${v.error.code}`, {
              detail: v.error.detail ?? '',
              repo: b.repo,
              branch: b.branch ?? 'main',
              when: v.error.retryAt ? fmt.dateTime(v.error.retryAt) : '',
            })}
          </p>
          {r ? (
            <p className="colony-muted">
              {t('updates.showingLast', { when: fmt.relative(r.checkedAt) })}
            </p>
          ) : null}
        </div>
      ) : null}
      {r?.kind === 'commits' && (r.aheadBy ?? 0) > 0 ? (
        <p className="colony-hint">{t('updates.localCommits', { count: r.aheadBy })}</p>
      ) : null}
      {b.dirty ? <p className="colony-hint">{t('updates.dirty')}</p> : null}
      <dl className="device-facts updates-versions">
        <div>
          <dt>{t('updates.current')}</dt>
          <dd>
            <Version version={b.version} sha={b.sha} url={b.commitUrl} />
            {b.commitDate ? (
              <span className="colony-muted"> · {fmt.dateTime(b.commitDate)}</span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>{t('updates.latest')}</dt>
          <dd>
            {r?.kind === 'commits' && r.latest ? (
              <>
                <Version version={null} sha={r.latest.sha} url={r.latest.url} />
                <span> {r.latest.title}</span>
                {r.latest.date ? (
                  <span className="colony-muted"> · {fmt.dateTime(r.latest.date)}</span>
                ) : null}
              </>
            ) : r?.kind === 'release' && r.release ? (
              <a href={r.release.url} target="_blank" rel="noopener noreferrer">
                {r.latestVersion}
              </a>
            ) : (
              '—'
            )}
          </dd>
        </div>
        {r?.branch ? (
          <div>
            <dt>{t('updates.branch')}</dt>
            <dd>{r.branch}</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}

function Version({
  version,
  sha,
  url,
}: {
  version: string | null;
  sha: string | null;
  url: string | null;
}) {
  const short = sha?.slice(0, 7);
  return (
    <>
      {version ? <span>{version} </span> : null}
      {short ? (
        url ? (
          <a href={url} target="_blank" rel="noopener noreferrer">
            <code>{short}</code>
          </a>
        ) : (
          <code>{short}</code>
        )
      ) : null}
    </>
  );
}

function WhatsNew({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const r = v.result!;
  if (r.kind === 'release' && r.release) {
    return (
      <colony-card heading={t('updates.whatsNew')}>
        <div className="colony-stack">
          <p>
            <a href={r.release.url} target="_blank" rel="noopener noreferrer">
              {r.release.name || r.release.tag}
            </a>
            {r.release.publishedAt ? (
              <span className="colony-muted"> · {fmt.dateTime(r.release.publishedAt)}</span>
            ) : null}
          </p>
          {/* Release notes are Markdown; shown as written (no HTML from outside). */}
          <pre className="release-notes">{r.release.notes || t('updates.noNotes')}</pre>
        </div>
      </colony-card>
    );
  }
  const commits = r.commits ?? [];
  return (
    <colony-card heading={t('updates.whatsNew')}>
      <div className="colony-stack">
        {r.pullRequests?.length ? (
          <>
            <h3 className="updates-sub">{t('updates.pullRequests')}</h3>
            <ul className="updates-list">
              {r.pullRequests.map((p) => (
                <li key={p.number}>
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    #{p.number}
                  </a>{' '}
                  {p.title}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <details open={!r.pullRequests?.length}>
          <summary>{t('updates.commits', { count: r.behindBy ?? commits.length })}</summary>
          <ul className="updates-list">
            {commits.map((c) => (
              <li key={c.sha}>
                <a href={c.url} target="_blank" rel="noopener noreferrer">
                  <code>{c.sha.slice(0, 7)}</code>
                </a>{' '}
                {c.title}
                {c.author || c.date ? (
                  <span className="colony-muted">
                    {' '}
                    · {[c.author, c.date ? fmt.date(c.date) : null].filter(Boolean).join(', ')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {(r.behindBy ?? 0) > commits.length ? (
            <p className="colony-muted">
              {t('updates.moreCommits', { count: (r.behindBy ?? 0) - commits.length })}
            </p>
          ) : null}
        </details>
      </div>
    </colony-card>
  );
}

function HowToUpgrade({ v }: { v: UpdateView }) {
  const { t } = useTranslation();
  const type = v.build.installType;
  return (
    <colony-card heading={t('updates.howTo')}>
      <div className="colony-stack">
        <p>{t(`updates.howToIntro.${type}`)}</p>
        <p className="colony-hint">
          <colony-icon name="alert" size={14}></colony-icon> {t('updates.backupFirst')}
        </p>
        <Command label={t('updates.backupCommand')} text={BACKUP} />
        <Command label={t('updates.upgradeCommand')} text={v.command} />
        {type !== 'release' && (!v.build.sourceDir || !v.build.installDir) ? (
          <p className="colony-hint">{t('updates.foldersUnknown')}</p>
        ) : null}
      </div>
    </colony-card>
  );
}

function Command({ label, text }: { label: string; text: string }) {
  return (
    <div className="colony-stack updates-command">
      <div className="colony-row row-between">
        <span>{label}</span>
        <CopyButton text={text} />
      </div>
      <pre className="command-block" aria-label={label}>
        {text}
      </pre>
    </div>
  );
}

function CheckSettings({ v, onSaved }: { v: UpdateView; onSaved: (v: UpdateView) => void }) {
  const { t } = useTranslation();
  const [token, setToken] = useState('');
  const interval = useMutation({
    mutationFn: (hours: number) =>
      patch<UpdateView>('/updates/settings', { updateCheckHours: hours }),
    onSuccess: onSaved,
  });
  const save = useMutation({
    mutationFn: () => put<UpdateView>('/updates/token', { token: token.trim() }),
    onSuccess: (r) => {
      setToken('');
      onSaved(r);
    },
  });
  const remove = useMutation({
    mutationFn: () => del<UpdateView>('/updates/token'),
    onSuccess: onSaved,
  });
  return (
    <colony-card heading={t('updates.settings')}>
      <div className="colony-stack">
        <ErrorNote error={interval.error ?? save.error ?? remove.error} />
        <div className="colony-field">
          <label htmlFor="update-interval">{t('updates.interval')}</label>
          <select
            id="update-interval"
            className="colony-select"
            value={v.intervalHours}
            onChange={(e) => interval.mutate(Number(e.target.value))}
          >
            {(INTERVALS.includes(v.intervalHours) ? INTERVALS : [...INTERVALS, v.intervalHours])
              .sort((a, b) => a - b)
              .map((h) => (
                <option key={h} value={h}>
                  {h === 0 ? t('updates.intervalOff') : t('updates.intervalHours', { count: h })}
                </option>
              ))}
          </select>
        </div>
        <form
          className="colony-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) save.mutate();
          }}
        >
          <div className="colony-field">
            <label htmlFor="update-token">{t('updates.token')}</label>
            <input
              id="update-token"
              className="colony-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={v.token === 'saved' ? t('updates.tokenSaved') : 'github_pat_…'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              aria-describedby="update-token-help"
            />
            <span id="update-token-help" className="colony-hint">
              {t('updates.tokenHelp', { repo: v.build.repo })}{' '}
              {v.token === 'env' ? t('updates.tokenFromEnv') : null}
            </span>
          </div>
          <div className="colony-row">
            <colony-button type="submit" size="sm" loading={save.isPending || undefined}>
              {t('updates.tokenSave')}
            </colony-button>
            {v.token === 'saved' ? (
              <colony-button
                size="sm"
                variant="ghost"
                loading={remove.isPending || undefined}
                onClick={() => remove.mutate()}
              >
                {t('updates.tokenRemove')}
              </colony-button>
            ) : null}
          </div>
        </form>
      </div>
    </colony-card>
  );
}
