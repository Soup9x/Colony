import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { del, get, patch, post, type Settings } from '../../api.js';
import { useMe, useRefreshSession } from '../../auth.js';
import { CopyButton, downloadText } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';
import { ConnectionCard } from './ConnectionCard.js';
import { SessionLimits } from './SessionLimits.js';
import { SessionsCard } from './SessionsCard.js';
import { PasswordForm } from '../PasswordPage.js';
import { useFormat } from '../../useFormat.js';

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
      {user.twoFactorEnabled && !enrolling ? <PasskeysCard /> : null}
      {!enrolling ? (
        <colony-card heading={t('security.passwordTitle')}>
          {user.hasPassword === false ? (
            <p className="colony-muted">{t('security.noPassword')}</p>
          ) : (
            <PasswordForm onDone={() => {}} />
          )}
        </colony-card>
      ) : null}
      {!enrolling ? <SessionsCard /> : null}
      {user.role === 'admin' && !enrolling ? (
        <>
          <AdminSecurityCard />
          <ConnectionCard />
        </>
      ) : null}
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
        {settings.data ? <SessionLimits settings={settings.data} /> : null}
        <ErrorNote error={save.error ?? settings.error} />
      </div>
    </colony-card>
  );
}

interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Passkeys: a quicker second factor than typing a code, where the browser allows them. */
function PasskeysCard() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const refresh = useRefreshSession();
  const list = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => get<{ items: Passkey[] }>('/auth/passkeys'),
  });
  const [name, setName] = useState('');
  const changed = () => {
    void qc.invalidateQueries({ queryKey: ['passkeys'] });
    void refresh();
  };
  const add = useMutation({
    mutationFn: async () => {
      const optionsJSON =
        await post<Parameters<typeof startRegistration>[0]['optionsJSON']>(
          '/auth/passkeys/options',
        );
      const response = await startRegistration({ optionsJSON });
      return post('/auth/passkeys', {
        name: name.trim() || t('security.passkeyDefault'),
        response,
      });
    },
    onSuccess: () => {
      setName('');
      changed();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/auth/passkeys/${encodeURIComponent(id)}`),
    onSuccess: changed,
  });
  // Browsers only offer passkeys on HTTPS (or localhost) with a host name, not an IP.
  const ipHost = /^[\d.]+$|^\[?[0-9a-f:]+\]?$/i.test(window.location.hostname);
  const usable = browserSupportsWebAuthn() && window.isSecureContext && !ipHost;

  return (
    <colony-card heading={t('security.passkeysTitle')}>
      <div className="colony-stack">
        <p className="colony-muted">{t('security.passkeysIntro')}</p>
        {list.data?.items.length ? (
          <ul className="passkey-list">
            {list.data.items.map((p) => (
              <li key={p.id} className="colony-row" data-passkey={p.name}>
                <colony-icon name="key" size={14}></colony-icon>
                <span>
                  <strong>{p.name}</strong>{' '}
                  <span className="colony-muted">
                    {p.lastUsedAt
                      ? t('security.passkeyUsed', { when: fmt.relative(p.lastUsedAt) })
                      : t('security.passkeyAdded', { when: fmt.relative(p.createdAt) })}
                  </span>
                </span>
                <colony-button
                  size="sm"
                  variant="ghost"
                  label={t('security.passkeyRemove', { name: p.name })}
                  loading={(remove.isPending && remove.variables === p.id) || undefined}
                  onClick={() => remove.mutate(p.id)}
                >
                  <colony-icon name="trash" size={14}></colony-icon>
                </colony-button>
              </li>
            ))}
          </ul>
        ) : null}
        {usable ? (
          <form
            className="colony-row passkey-add"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <Field
              label={t('security.passkeyName')}
              value={name}
              maxLength={60}
              placeholder={t('security.passkeyDefault')}
              onChange={(e) => setName(e.target.value)}
            />
            <colony-button type="submit" loading={add.isPending || undefined}>
              <colony-icon name="plus" size={14}></colony-icon>
              {t('security.passkeyAdd')}
            </colony-button>
          </form>
        ) : (
          <span className="colony-hint">{t('security.passkeysUnavailable')}</span>
        )}
        <ErrorNote error={add.error ?? remove.error ?? list.error} />
      </div>
    </colony-card>
  );
}
