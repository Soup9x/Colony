import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, post, put } from '../../api.js';
import { AutomationDialog } from '../../automations/AutomationDialog.js';
import {
  describeStep,
  describeTrigger,
  knownQuery,
  newAutomation,
  suggestions,
  type Automation,
  type AutomationInput,
  type Known,
  type Run,
} from '../../automations/automations.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';

const RUN_TONE = { ok: 'up', error: 'down', held: 'degraded' } as const;

/** Admin → Automations: when something happens, do something about it. */
export function AutomationsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['automations'],
    queryFn: () => get<{ items: Automation[] }>('/automations'),
    refetchInterval: 15_000,
  });
  const known = useQuery(knownQuery);
  const [editing, setEditing] = useState<Automation | AutomationInput | null>(null);
  const [asking, setAsking] = useState<{ what: 'run' | 'delete'; item: Automation } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['automations'] });

  const toggle = useMutation({
    mutationFn: (a: Automation) => {
      const { id, lastRun: _lastRun, ...input } = a;
      return put(`/automations/${id}`, { ...input, enabled: !a.enabled });
    },
    onSettled: refresh,
  });
  const answer = useMutation({
    mutationFn: async ({ what, item }: { what: 'run' | 'delete'; item: Automation }) => {
      if (what === 'run') await post(`/automations/${item.id}/run`);
      else await del(`/automations/${item.id}`);
    },
    onSuccess: () => setAsking(null),
    onSettled: refresh,
  });

  const items = list.data?.items ?? [];
  const ideas = known.data && list.data ? suggestions(known.data.options, items) : [];

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('automations.title')}</h2>
        <colony-button
          variant="primary"
          size="sm"
          disabled={!known.data || undefined}
          onClick={() => setEditing(newAutomation())}
        >
          <colony-icon name="plus" size={14}></colony-icon>
          {t('automations.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('automations.intro')}</p>
      {ideas.length ? (
        <div className="colony-row alert-suggestions" data-suggestions>
          <span className="colony-muted">{t('automations.startWith')}</span>
          {ideas.map((s) => (
            <colony-button
              key={s.id}
              size="sm"
              onClick={() => setEditing({ ...s.draft, name: t(`automations.suggested.${s.id}`) })}
            >
              <colony-icon name="plus" size={14}></colony-icon>
              {t(`automations.suggested.${s.id}`)}
            </colony-button>
          ))}
        </div>
      ) : null}
      <ErrorNote error={list.error ?? known.error ?? toggle.error} />
      {known.data && items.length ? (
        <ul className="automation-list">
          {items.map((a) => (
            <Row
              key={a.id}
              item={a}
              known={known.data}
              busy={toggle.isPending}
              onToggle={() => toggle.mutate(a)}
              onEdit={() => setEditing(a)}
              onAsk={(what) => {
                answer.reset();
                setAsking({ what, item: a });
              }}
            />
          ))}
        </ul>
      ) : list.data && !items.length ? (
        <p className="colony-muted">{t('automations.none')}</p>
      ) : null}

      {editing && known.data ? (
        <AutomationDialog
          value={editing}
          known={known.data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      ) : null}
      {asking ? (
        <colony-modal
          open
          heading={t(asking.what === 'run' ? 'automations.runNamed' : 'automations.deleteNamed', {
            name: asking.item.name,
          })}
          oncolony-close={() => setAsking(null)}
        >
          <div className="colony-stack">
            <p>{t(asking.what === 'run' ? 'automations.runText' : 'automations.deleteText')}</p>
            <ErrorNote error={answer.error} />
            <div className="colony-row">
              <colony-button
                variant={asking.what === 'run' ? 'primary' : 'danger'}
                loading={answer.isPending || undefined}
                onClick={() => answer.mutate(asking)}
              >
                {t(asking.what === 'run' ? 'automations.run' : 'automations.delete')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setAsking(null)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
    </div>
  );
}

function Row({
  item,
  known,
  busy,
  onToggle,
  onEdit,
  onAsk,
}: {
  item: Automation;
  known: Known;
  busy: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onAsk: (what: 'run' | 'delete') => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const runs = useQuery({
    // A new run changes the key's last part, so the open list follows.
    queryKey: ['automations', item.id, 'runs', item.lastRun?.id],
    queryFn: () => get<{ items: Run[] }>(`/automations/${item.id}/runs`),
    enabled: open && item.lastRun !== null,
    placeholderData: (before) => before,
  });
  return (
    <li className="automation" data-automation={item.name} data-off={item.enabled ? undefined : ''}>
      <div className="automation-head">
        <strong>{item.name}</strong>
        <label className="check">
          <input
            type="checkbox"
            checked={item.enabled}
            disabled={busy}
            aria-label={t('automations.turnOn', { name: item.name })}
            onChange={onToggle}
          />
          <span>{t('automations.on')}</span>
        </label>
      </div>
      <dl className="automation-rule">
        <dt>{t('automations.whenTitle')}</dt>
        <dd>{describeTrigger(t, i18n.language, item.trigger, known)}</dd>
        <dt>{t('automations.doTitle')}</dt>
        <dd>
          <ol>
            {item.steps.map((s, i) => (
              <li key={i}>{describeStep(t, s, known)}</li>
            ))}
          </ol>
        </dd>
      </dl>
      {item.lastRun ? (
        <details onToggle={(ev) => setOpen(ev.currentTarget.open)}>
          <summary>
            <LastRun run={item.lastRun} />
          </summary>
          <ul className="automation-runs" aria-label={t('automations.runsTitle')}>
            {(runs.data?.items ?? [item.lastRun]).map((r) => (
              <RunLine key={r.id} run={r} />
            ))}
          </ul>
          <ErrorNote error={runs.error} />
        </details>
      ) : (
        <span className="colony-muted automation-note">{t('automations.neverRan')}</span>
      )}
      <div className="colony-row">
        <colony-button size="sm" onClick={() => onAsk('run')}>
          {t('automations.run')}
        </colony-button>
        <colony-button size="sm" variant="ghost" onClick={onEdit}>
          {t('automations.edit')}
        </colony-button>
        <colony-button
          size="sm"
          variant="ghost"
          label={t('automations.deleteNamed', { name: item.name })}
          onClick={() => onAsk('delete')}
        >
          <colony-icon name="trash" size={14}></colony-icon>
        </colony-button>
      </div>
    </li>
  );
}

const Badge = ({ run }: { run: Run }) => {
  const { t } = useTranslation();
  return (
    <colony-badge tone={RUN_TONE[run.status]}>{t(`automations.status.${run.status}`)}</colony-badge>
  );
};

function LastRun({ run }: { run: Run }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  return (
    <span className="automation-last">
      {t('automations.lastRan', { when: fmt.relative(run.startedAt) })} <Badge run={run} />
    </span>
  );
}

function RunLine({ run }: { run: Run }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  return (
    <li>
      <div className="automation-last">
        <time dateTime={run.startedAt}>{fmt.dateTime(run.startedAt)}</time> <Badge run={run} />
      </div>
      <div>{run.cause}</div>
      {run.status === 'held' ? (
        <div className="colony-muted">{t('automations.heldText')}</div>
      ) : null}
      {run.results.map((r, i) => (
        <div key={i} className={r.status === 'error' ? 'automation-failed' : 'colony-muted'}>
          {i + 1}.{' '}
          {r.message || t(`automations.${r.status === 'skipped' ? 'skipped' : 'status.ok'}`)}
        </div>
      ))}
    </li>
  );
}
