import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { get, patch, post, type Settings } from '../../api.js';
import { useMe, useRefreshSession } from '../../auth.js';
import { CopyButton, downloadText } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';
import { PasswordForm } from '../PasswordPage.js';

export function SecuritySettings() {
  const { t } = useTranslation();
  const me = useMe();
  const user = me.data?.user;
  const enrolling = me.data?.state === 'mfa_enroll';
  if (!user) return null;
  return (
    <div className="colony-stack">
      {enrolling ? (
        <div className="callout warn" role="alert">
          <colony-icon name="shield" size={18}></colony-icon>
          <p>{t('security.required')}</p>
        </div>
      ) : null}
      <TwoFactorCard enabled={user.twoFactorEnabled} />
      {!enrolling ? (
        <colony-card heading={t('security.passwordTitle')}>
          <PasswordForm onDone={() => {}} />
        </colony-card>
      ) : null}
      {user.role === 'admin' && !enrolling ? <AdminSecurityCard /> : null}
    </div>
  );
}

function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const text = `${t('security.backupFileTitle')}\n${window.location.host}\n\n${codes.join('\n')}\n`;
  return (
    <div className="colony-stack">
      <p>{t('security.backupIntro')}</p>
      <ul className="code-list">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <div className="colony-row">
        <colony-button onClick={() => downloadText('colony-backup-codes.txt', text)}>
          <colony-icon name="download" size={14}></colony-icon>
          {t('common.download')}
        </colony-button>
        <CopyButton text={codes.join('\n')} size="md" />
        <colony-button variant="primary" onClick={onDone}>
          {t('common.done')}
        </colony-button>
      </div>
    </div>
  );
}

function TwoFactorCard({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const refresh = useRefreshSession();
  const [phase, setPhase] = useState<'idle' | 'scan' | 'codes' | 'disable' | 'regen'>('idle');
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const r = await post<{ secret: string; uri: string }>('/auth/2fa/setup');
      // Loaded on demand: only needed while enrolling.
      const { default: QRCode } = await import('qrcode');
      const qr = await QRCode.toString(r.uri, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
      });
      setSetup({ ...r, qr });
      setCode('');
      setPhase('scan');
    });

  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<{ backupCodes: string[] }>('/auth/2fa/enable', { code });
      setCodes(r.backupCodes);
      setPhase('codes');
    });
  };

  const disable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/2fa/disable', { password });
      setPassword('');
      setPhase('idle');
      await refresh();
    });
  };

  const regenerate = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<{ backupCodes: string[] }>('/auth/2fa/backup-codes', { password });
      setPassword('');
      setCodes(r.backupCodes);
      setPhase('codes');
    });
  };

  const finish = async () => {
    setPhase('idle');
    setSetup(null);
    await refresh();
  };

  return (
    <colony-card heading={t('security.twoFactorTitle')} status={enabled ? 'up' : 'unknown'}>
      <div className="colony-stack">
        {phase === 'idle' && (
          <>
            <p className="colony-muted" style={{ margin: 0 }}>
              {enabled ? t('security.twoFactorOn') : t('security.twoFactorOff')}
            </p>
            <div className="colony-row">
              {enabled ? (
                <>
                  <colony-button onClick={() => setPhase('regen')}>
                    {t('security.newBackupCodes')}
                  </colony-button>
                  <colony-button variant="danger" onClick={() => setPhase('disable')}>
                    {t('security.disable')}
                  </colony-button>
                </>
              ) : (
                <colony-button variant="primary" loading={busy || undefined} onClick={start}>
                  <colony-icon name="shield" size={14}></colony-icon>
                  {t('security.enable')}
                </colony-button>
              )}
            </div>
          </>
        )}
        {phase === 'scan' && setup && (
          <form className="colony-stack" onSubmit={confirm}>
            <p style={{ margin: 0 }}>{t('security.scan')}</p>
            <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qr }} />
            <details className="help">
              <summary>{t('security.cantScan')}</summary>
              <p>{t('security.manualKey')}</p>
              <div className="colony-row">
                <code className="secret-inline">{setup.secret}</code>
                <CopyButton text={setup.secret} />
              </div>
            </details>
            <Field
              label={t('security.enterCode')}
              className="colony-code-input"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              autoFocus
              required
            />
            <div className="colony-row">
              <colony-button variant="ghost" onClick={() => setPhase('idle')}>
                {t('common.cancel')}
              </colony-button>
              <colony-button type="submit" variant="primary" loading={busy || undefined}>
                {t('security.confirmEnable')}
              </colony-button>
            </div>
          </form>
        )}
        {phase === 'codes' && <BackupCodes codes={codes} onDone={finish} />}
        {(phase === 'disable' || phase === 'regen') && (
          <form className="colony-stack" onSubmit={phase === 'disable' ? disable : regenerate}>
            <p style={{ margin: 0 }}>
              {phase === 'disable' ? t('security.disableConfirm') : t('security.regenConfirm')}
            </p>
            <Field
              label={t('login.password')}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              required
            />
            <div className="colony-row">
              <colony-button variant="ghost" onClick={() => setPhase('idle')}>
                {t('common.cancel')}
              </colony-button>
              <colony-button
                type="submit"
                variant={phase === 'disable' ? 'danger' : 'primary'}
                loading={busy || undefined}
              >
                {phase === 'disable' ? t('security.disable') : t('security.newBackupCodes')}
              </colony-button>
            </div>
          </form>
        )}
        <ErrorNote error={error} />
      </div>
    </colony-card>
  );
}

function AdminSecurityCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const [value, setValue] = useState(false);
  useEffect(() => {
    if (settings.data) setValue(settings.data.require2fa);
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (require2fa: boolean) => patch<Settings>('/settings', { require2fa }),
    onSuccess: (data) => qc.setQueryData(['settings'], data),
  });
  return (
    <colony-card heading={t('security.adminTitle')}>
      <div className="colony-stack">
        <label className="check">
          <input
            type="checkbox"
            checked={value}
            disabled={!settings.data || save.isPending}
            onChange={(e) => {
              setValue(e.target.checked);
              save.mutate(e.target.checked);
            }}
          />
          <span>
            <strong>{t('security.require2fa')}</strong>
            <br />
            <span className="colony-muted">{t('security.require2faHint')}</span>
          </span>
        </label>
        <ErrorNote error={save.error ?? settings.error} />
      </div>
    </colony-card>
  );
}
