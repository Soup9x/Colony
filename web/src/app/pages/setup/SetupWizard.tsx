import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useMe, useRefreshSession } from '../../auth.js';
import { AuthLayout } from '../../components/AuthLayout.js';
import { AdminStep } from './AdminStep.js';
import { AgentStep } from './AgentStep.js';
import { BoardStep } from './BoardStep.js';
import { CodeStep } from './CodeStep.js';
import { PreferencesStep } from './PreferencesStep.js';
import { RecoveryStep } from './RecoveryStep.js';

/**
 * First-run wizard (SPEC order): setup code → admin → recovery kit → time zone & units →
 * starter board → first agent. Steps after the admin exist need the admin session, so a
 * reload resumes at the recovery kit.
 */
const STEPS = ['code', 'admin', 'recovery', 'preferences', 'board', 'agent'] as const;
type Step = (typeof STEPS)[number];

export function SetupWizard() {
  const { t } = useTranslation();
  const me = useMe();
  const refresh = useRefreshSession();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(me.data ? 'recovery' : 'code');
  const [code, setCode] = useState('');
  const [starterBoard, setStarterBoard] = useState<'empty' | 'sample'>('sample');

  const index = STEPS.indexOf(step);
  // The code and admin steps count as one ("Create your account") for the progress label.
  const shown = Math.max(1, index);

  return (
    <AuthLayout wide={step === 'recovery' || step === 'board'}>
      <div className="wizard-progress" aria-label={t('setup.progress', { step: shown, total: 5 })}>
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={n < shown ? 'done' : n === shown ? 'current' : ''} />
        ))}
      </div>
      {step === 'code' && (
        <CodeStep
          onNext={(c) => {
            setCode(c);
            setStep('admin');
          }}
        />
      )}
      {step === 'admin' && (
        <AdminStep
          code={code}
          onBack={() => setStep('code')}
          onNext={async () => {
            await refresh();
            setStep('recovery');
          }}
        />
      )}
      {step === 'recovery' && <RecoveryStep onNext={() => setStep('preferences')} />}
      {step === 'preferences' && <PreferencesStep onNext={() => setStep('board')} />}
      {step === 'board' && (
        <BoardStep
          value={starterBoard}
          onChange={setStarterBoard}
          onBack={() => setStep('preferences')}
          onNext={() => setStep('agent')}
        />
      )}
      {step === 'agent' && (
        <AgentStep
          starterBoard={starterBoard}
          onBack={() => setStep('board')}
          onDone={async () => {
            await refresh();
            navigate('/', { replace: true });
          }}
        />
      )}
    </AuthLayout>
  );
}
