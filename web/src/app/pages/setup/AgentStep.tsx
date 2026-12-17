import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';

/**
 * Optional first agent. The agent and its enrollment arrive in Phase 5; until then this
 * step explains what's coming and lets the user finish.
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
      <p className="colony-muted">{t('setup.agent.notYet')}</p>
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
