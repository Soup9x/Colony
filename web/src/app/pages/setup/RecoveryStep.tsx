import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { CopyButton, downloadText } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';

type Kit = { masterKey: string; recoveryCode: string; createdAt: string };

export function recoveryKitText(kit: Kit, host: string, t: (k: string) => string): string {
  return [
    t('setup.recovery.fileTitle'),
    `${t('setup.recovery.fileInstance')}: ${host}`,
    `${t('setup.recovery.fileCreated')}: ${kit.createdAt}`,
    '',
    `${t('setup.recovery.masterKey')}:`,
    kit.masterKey,
    '',
    `${t('setup.recovery.recoveryCode')}:`,
    kit.recoveryCode,
    '',
    t('setup.recovery.fileExplain'),
    '',
  ].join('\n');
}

export function RecoveryStep({ onNext }: { onNext: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState(false);
  const kit = useMutation({ mutationFn: () => post<Kit>('/setup/recovery-kit') });
  const { mutate } = kit;
  // Generate once when the step opens (each request issues a new recovery code).
  useEffect(() => mutate(), [mutate]);

  const text = kit.data ? recoveryKitText(kit.data, window.location.host, t) : '';

  return (
    <div className="colony-stack">
      <div>
        <h1>{t('setup.recovery.title')}</h1>
        <p className="colony-muted">{t('setup.recovery.intro')}</p>
      </div>
      <div className="callout">
        <colony-icon name="shield" size={18}></colony-icon>
        <p>{t('setup.recovery.why')}</p>
      </div>
      <ErrorNote error={kit.error} />
      {kit.data ? (
        <>
          <div className="secret-block">
            <span className="colony-muted">{t('setup.recovery.masterKey')}</span>
            <code>{kit.data.masterKey}</code>
            <span className="colony-muted">{t('setup.recovery.recoveryCode')}</span>
            <code>{kit.data.recoveryCode}</code>
          </div>
          <div className="colony-row">
            <colony-button
              variant="primary"
              onClick={() => {
                downloadText('colony-recovery-kit.txt', text);
                setSaved(true);
              }}
            >
              <colony-icon name="download" size={14}></colony-icon>
              {t('setup.recovery.download')}
            </colony-button>
            <CopyButton text={text} size="md" />
          </div>
          <label className="check">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            {t('setup.recovery.confirm')}
          </label>
        </>
      ) : null}
      <div className="wizard-actions">
        <span />
        <colony-button variant="primary" disabled={!saved || undefined} onClick={onNext}>
          {t('common.continue')}
        </colony-button>
      </div>
    </div>
  );
}
