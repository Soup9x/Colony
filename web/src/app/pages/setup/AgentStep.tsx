import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { AgentInstaller } from '../admin/AgentsPage.js';

/**
 * Optional first agent (SPEC: the wizard's agent step suggests installing one on the Colony
 * host itself). The same command generator as Admin → Agents; skipping is fine.
 */
export function AgentStep({
  starterBoard,
  onBack,
  onDone,
}: {
  starterBoard: 'empty' | 'sample';
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [show, setShow] = useState(false);

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('/setup/finish', { starterBoard });
      await onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <div className="colony-stack">
      <div>
        <h1>{t('setup.agent.title')}</h1>
        <p className="colony-muted">{t('setup.agent.intro')}</p>
      </div>
      <div className="callout">
        <colony-icon name="server" size={18}></colony-icon>
        <p>{t('setup.agent.suggestHost')}</p>
      </div>
      {show ? (
        <AgentInstaller />
      ) : (
        <div>
          <colony-button onClick={() => setShow(true)}>
            <colony-icon name="terminal" size={14}></colony-icon>
            {t('setup.agent.install')}
          </colony-button>
        </div>
      )}
      <p className="colony-muted">{t('setup.agent.later')}</p>
      <ErrorNote error={error} />
      <div className="wizard-actions">
        <colony-button variant="ghost" onClick={onBack}>
          {t('common.back')}
        </colony-button>
        <colony-button variant="primary" loading={busy || undefined} onClick={finish}>
          {t('setup.agent.finish')}
        </colony-button>
      </div>
    </div>
  );
}
