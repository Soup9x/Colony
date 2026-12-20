import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ErrorNote } from '../../components/ErrorNote.js';
import { isDevVersion, useUpdates, useVersion, versionLabel } from '../../updates.js';
import { useFormat } from '../../useFormat.js';

/** Admin → About: what this Colony was built from, and where. */
export function AboutPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const version = useVersion();
  // Admins also see the host folders it was built from and installed in.
  const updates = useUpdates();
  const v = version.data;
  const b = updates.data?.build;
  const rows: [string, React.ReactNode][] = v
    ? [
        [
          t('about.version'),
          isDevVersion(v.version) ? (
            <>
              {versionLabel(v, t, (d) => fmt.date(d))}{' '}
              <small className="colony-muted">({v.version})</small>
            </>
          ) : (
            v.version
          ),
        ],
        [t('about.installType'), t(`about.installTypes.${v.installType}`)],
        [
          t('about.commit'),
          v.sha ? (
            <>
              {v.commitUrl ? (
                <a href={v.commitUrl} target="_blank" rel="noopener noreferrer">
                  <code>{v.sha}</code>
                </a>
              ) : (
                <code>{v.sha}</code>
              )}
              {v.dirty ? <span className="colony-muted"> ({t('about.dirty')})</span> : null}
            </>
          ) : (
            t('about.unknown')
          ),
        ],
        [t('about.branch'), v.branch ?? t('about.unknown')],
        [t('about.commitDate'), v.commitDate ? fmt.dateTime(v.commitDate) : t('about.unknown')],
        [t('about.buildTime'), v.buildTime ? fmt.dateTime(v.buildTime) : t('about.unknown')],
        [t('about.repo'), v.repo],
        ...(b?.sourceDir
          ? ([[t('about.sourceDir'), <code key="s">{b.sourceDir}</code>]] as [
              string,
              React.ReactNode,
            ][])
          : []),
        ...(b?.installDir
          ? ([[t('about.installDir'), <code key="i">{b.installDir}</code>]] as [
              string,
              React.ReactNode,
            ][])
          : []),
      ]
    : [];
  return (
    <colony-card heading={t('about.title')}>
      <div className="colony-stack">
        <ErrorNote error={version.error} />
        <dl className="device-facts">
          {rows.map(([k, val]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{val}</dd>
            </div>
          ))}
        </dl>
        <p>
          <Link to="/admin/updates">{t('about.checkUpdates')}</Link>
        </p>
      </div>
    </colony-card>
  );
}
