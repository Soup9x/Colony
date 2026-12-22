import { useTranslation } from 'react-i18next';
import { CopyButton } from '../components/CopyButton.js';
import { useFormat } from '../useFormat.js';
import type { Agent, AgentReading } from './data.js';
import { SpeedtestControls } from './SpeedtestSchedule.js';

/**
 * How to allow a collector on the host itself, where Colony can't: the command for an
 * installed agent, or the variable to add for the Docker agent.
 */
export function enableCommand(agent: Pick<Agent, 'os' | 'container'>, name: string): string {
  if (agent.container) return `-e COLONY_${name.toUpperCase().replace(/-/g, '_')}=1`;
  if (agent.os === 'windows')
    return `& "$env:ProgramFiles\\Colony Agent\\colony-agent.exe" settings --${name} on`;
  return `sudo colony-agent settings --${name} on`;
}

const DOT: Record<AgentReading['state'], 'up' | 'degraded' | 'unknown'> = {
  on: 'up',
  idle: 'unknown',
  off: 'unknown',
  outdated: 'degraded',
  missing: 'degraded',
};

/**
 * What a host's agent reads, what it could read, and what a module wants from it but can't
 * get, each with the reason and, where the host has to do something, the exact command.
 */
export function AgentReads({ agent, admin }: { agent: Agent; admin: boolean }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  if (!agent.reads.length) return <p className="colony-muted">{t('agents.reads.none')}</p>;
  return (
    <ul className="agent-reads">
      {agent.reads.map((r) => {
        const schedule = r.name === 'speedtest' && r.state === 'on' ? agent.speedtest : null;
        const paused = schedule?.enabled === false;
        const failing = r.state === 'on' && !paused && Boolean(r.error);
        // Something a module is waiting for, or that the admin could turn on.
        const wanted = r.modules.length > 0;
        const why =
          r.state === 'missing'
            ? agent.container
              ? t('agents.reads.missingDocker')
              : r.name === 'docker' && agent.os === 'windows'
                ? t('agents.reads.missingWindows')
                : t('agents.reads.missingOld')
            : r.state === 'outdated'
              ? t('agents.reads.outdated')
              : r.state === 'off'
                ? t(
                    `agents.reads.${r.locked ? 'locked' : r.tooOld ? 'tooOld' : 'off'}${agent.container ? 'Docker' : ''}`,
                  )
                : r.state === 'idle'
                  ? t(r.unassigned ? 'agents.reads.unassigned' : 'agents.reads.idle')
                  : null;
        return (
          <li key={r.name} data-reading={r.name} data-state={r.state}>
            <colony-status
              variant="dot"
              state={
                failing
                  ? 'down'
                  : paused
                    ? 'unknown'
                    : r.state === 'off' && wanted && !r.locked
                      ? 'degraded'
                      : DOT[r.state]
              }
            />
            <div className="agent-read-what">
              <div className="colony-row">
                <strong>{t(`agents.reads.names.${r.name}`, { defaultValue: r.name })}</strong>
                <span className="colony-muted">
                  {paused
                    ? t('agents.speedtest.paused')
                    : t(`agents.reads.states.${r.locked ? 'locked' : r.state}`)}
                </span>
              </div>
              <small className="colony-muted">
                {[
                  wanted ? t('agents.reads.usedBy', { modules: r.modules.join(', ') }) : null,
                  r.state === 'on' && r.lastAt && agent.online
                    ? t('agents.reads.last', { when: fmt.relative(r.lastAt) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {failing ? <small className="colony-error">{r.error}</small> : null}
              {schedule ? (
                <SpeedtestControls agent={agent} schedule={schedule} admin={admin} />
              ) : null}
              {why ? <small className="colony-muted">{why}</small> : null}
              {r.state === 'off' && admin ? (
                <div className="colony-row agent-read-command">
                  <code>{enableCommand(agent, r.name)}</code>
                  <CopyButton text={enableCommand(agent, r.name)} />
                </div>
              ) : null}
              {r.state === 'off' && r.unsure ? (
                <small className="colony-muted">{t('agents.reads.unsure')}</small>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
