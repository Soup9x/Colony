import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { frontendRunning, reloadHeld, usePendingConfirm } from '../board/modules.js';
import { live } from '../live.js';

/**
 * Shell-wide live wiring: module updates (refresh widget types; reload the page when a module
 * whose code runs here changed, or offer to while the board editor is open), the socket being
 * closed because the session ended or coming back after a restart, and confirmations asked
 * by widgets' actions.
 */
export function LiveBridge() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [outdated, setOutdated] = useState<string | null>(null);
  const [confirm, answer] = usePendingConfirm();

  useEffect(() => {
    live.onSignedOut = () => void qc.invalidateQueries({ queryKey: ['me'] });
    // Back after Colony restarted or the network dropped: events were missed, and queries
    // that gave up meanwhile show an error. Ask for everything on screen again.
    live.onReconnect = () => void qc.invalidateQueries();
    const offAppearance = live.on('appearance', () => {
      void qc.invalidateQueries({ queryKey: ['appearance'] });
    });
    // Agents connect, report and update: refresh agent lists and device pages.
    const offAgents = live.on('agents', () => {
      void qc.invalidateQueries({ queryKey: ['agents'] });
      void qc.invalidateQueries({ queryKey: ['devices'] });
    });
    const offModules = live.on('modules', (m) => {
      const id = (m.data as { id?: string } | undefined)?.id ?? '';
      void qc.invalidateQueries({ queryKey: ['widget-types'] });
      void qc.invalidateQueries({ queryKey: ['pages'] });
      void qc.invalidateQueries({ queryKey: ['modules'] });
      void qc.invalidateQueries({ queryKey: ['module'] });
      void qc.invalidateQueries({ queryKey: ['device-sections'] });
      if (!frontendRunning(id)) return;
      // Custom elements can't be redefined: new module code needs a fresh page.
      if (reloadHeld()) setOutdated(id);
      else window.location.reload();
    });
    return () => {
      live.onReconnect = () => {};
      offAppearance();
      offAgents();
      offModules();
    };
  }, [qc]);

  return (
    <>
      {outdated ? (
        <div className="live-banner" role="status">
          <span>{t('live.moduleUpdated', { id: outdated })}</span>
          <colony-button size="sm" onClick={() => window.location.reload()}>
            {t('live.reload')}
          </colony-button>
          <colony-button variant="ghost" size="sm" onClick={() => setOutdated(null)}>
            {t('live.later')}
          </colony-button>
        </div>
      ) : null}
      {confirm ? (
        <colony-modal open heading={t('live.confirmTitle')} oncolony-close={() => answer(false)}>
          <p>{confirm.message}</p>
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => answer(false)}>
              {t('common.cancel')}
            </colony-button>
            <colony-button variant="danger" onClick={() => answer(true)}>
              {t('live.confirm')}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
    </>
  );
}
