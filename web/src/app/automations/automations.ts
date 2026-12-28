import type { TFunction } from 'i18next';
import { get, type JsonSchema } from '../api.js';
import type { Severity } from '../pages/admin/NotificationsPage.js';

/** Automations as `/api/v1/automations` has them (core/src/hub/automations.ts), in words. */

export type Trigger =
  | {
      kind: 'problem';
      source: string;
      contains: string;
      when: 'starts' | 'ends';
      forMin: number;
    }
  | { kind: 'status'; subject: string; state: 'down' | 'up'; forMin: number }
  | { kind: 'alert'; ruleId: number; when: 'fired' | 'resolved' }
  | { kind: 'event'; type: string; match: Record<string, string> }
  | { kind: 'time'; at: string; days: number[] };
export type TriggerKind = Trigger['kind'];

export type Step =
  | { kind: 'notify'; title: string; body: string; severity: Severity; channelIds: number[] }
  | {
      kind: 'action';
      action: string;
      target: string | null;
      params: Record<string, unknown>;
    }
  | { kind: 'screen'; screen: string; show: { boardId: number } | { playlistId: number } };

export interface Run {
  id: number;
  startedAt: string;
  cause: string;
  status: 'ok' | 'error' | 'held';
  results: { status: 'ok' | 'error' | 'skipped'; message: string }[];
}

export interface AutomationInput {
  name: string;
  enabled: boolean;
  trigger: Trigger;
  steps: Step[];
  cooldownMin: number;
  approved: boolean;
}
export interface Automation extends AutomationInput {
  id: number;
  lastRun: Run | null;
}

export interface EventOption {
  type: string;
  sourceName: string;
  description?: string;
  fields: { key: string; title?: string; examples?: string[] }[];
}
export interface ActionOption {
  key: string;
  name: string;
  description?: string;
  moduleId: string;
  moduleName: string;
  target: 'none' | 'device' | 'container' | 'integration';
  targetLookup?: string;
  paramsSchema?: JsonSchema;
  available: boolean;
}
export interface Options {
  events: EventOption[];
  sources: string[];
  actions: ActionOption[];
}

interface Named {
  id: number;
  name: string;
}
/** Everything a rule can name, for its form and its description. */
export interface Known {
  options: Options;
  devices: Named[];
  integrations: (Named & { type: string })[];
  boards: Named[];
  playlists: Named[];
  channels: (Named & { alerts: boolean })[];
  rules: Named[];
}

const items =
  <T>(path: string) =>
  async () =>
    (await get<{ items: T[] }>(path)).items;

export const knownQuery = {
  queryKey: ['automation-known'],
  queryFn: async (): Promise<Known> => {
    const [options, devices, integrations, boards, playlists, channels, rules] = await Promise.all([
      get<Options>('/automations/options'),
      items<Named>('/devices')(),
      items<Named & { type: string }>('/integrations')(),
      items<Named>('/boards')(),
      items<Named>('/playlists')(),
      items<Named & { alerts: boolean }>('/notification-channels')(),
      items<Named>('/alert-rules')(),
    ]);
    return { options, devices, integrations, boards, playlists, channels, rules };
  },
};

export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
/** Monday first; 0 is Sunday. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];
export function dayName(locale: string, day: number, style: 'short' | 'long' = 'short'): string {
  // 2024-09-01 was a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(
    Date.UTC(2024, 8, 1 + day),
  );
}

export function describeTrigger(t: TFunction, locale: string, x: Trigger, known: Known): string {
  const gone = t('automations.describe.gone');
  const nameIn = (list: Named[], id: number) => list.find((i) => i.id === id)?.name ?? gone;
  const lasting = (text: string, min: number) =>
    min > 0 ? t('automations.describe.forMin', { text, count: min }) : text;
  switch (x.kind) {
    case 'problem': {
      const text = t(`automations.describe.problem_${x.when}${x.source ? '_source' : ''}`, {
        source: x.source,
      });
      return lasting(
        x.contains ? t('automations.describe.mentions', { text, word: x.contains }) : text,
        x.forMin,
      );
    }
    case 'status': {
      const [kind, id] = x.subject.split(':');
      const name = nameIn(kind === 'device' ? known.devices : known.integrations, Number(id));
      return lasting(t(`automations.describe.${x.state}`, { name }), x.forMin);
    }
    case 'alert':
      return t(`automations.describe.${x.when}`, { name: nameIn(known.rules, x.ruleId) });
    case 'event': {
      const text = known.options.events.find((e) => e.type === x.type)?.description ?? x.type;
      const match = Object.values(x.match).join(', ');
      const plain = text.replace(/\.$/, '');
      return match ? t('automations.describe.event', { text: plain, match }) : plain;
    }
    case 'time':
      return t('automations.describe.time', {
        time: x.at,
        days:
          x.days.length === 7
            ? t('automations.describe.everyDay')
            : WEEK.filter((d) => x.days.includes(d))
                .map((d) => dayName(locale, d))
                .join(', '),
      });
  }
}

/** The part of a container's target that people know it by. */
export const containerName = (target: string | null) => target?.split('/').slice(1).join('/') ?? '';

export function describeStep(t: TFunction, s: Step, known: Known): string {
  const gone = t('automations.describe.gone');
  if (s.kind === 'notify') {
    const channels = known.channels.filter((c) => s.channelIds.includes(c.id)).map((c) => c.name);
    return channels.length
      ? t('automations.describe.notifyTo', { channels: channels.join(', ') })
      : t('automations.describe.notify');
  }
  if (s.kind === 'action') {
    const action = known.options.actions.find((a) => a.key === s.action)?.name ?? s.action;
    const [kind, id] = (s.target ?? '').split(':');
    const what =
      typeof s.params.name === 'string'
        ? s.params.name
        : kind === 'container'
          ? containerName(s.target)
          : kind === 'device'
            ? (known.devices.find((d) => d.id === Number(id))?.name ?? gone)
            : '';
    return what ? t('automations.describe.action', { action, what }) : action;
  }
  const board =
    'boardId' in s.show
      ? known.boards.find((b) => b.id === (s.show as { boardId: number }).boardId)
      : known.playlists.find((p) => p.id === (s.show as { playlistId: number }).playlistId);
  return t('automations.describe.screen', {
    board: board?.name ?? gone,
    screen: s.screen || t('automations.describe.allScreens'),
  });
}

/** Fields that picking a search result fills in: people pick by name, and never see these. */
export function filledFields(schema: JsonSchema): Map<string, string> {
  return new Map(
    Object.entries(schema.properties ?? {}).flatMap(([name, p]) =>
      (p['x-colony-lookup-fills'] ?? []).map((f) => [f, name] as const),
    ),
  );
}
export function shownSchema(schema: JsonSchema): JsonSchema {
  const filled = filledFields(schema);
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).filter(([k]) => !filled.has(k)),
    ),
  };
}

/** The name of what an action is for, once it's picked from its search box. */
export function pickedName(step: Step | undefined, known: Known): string {
  if (step?.kind !== 'action') return '';
  const schema = known.options.actions.find((a) => a.key === step.action)?.paramsSchema;
  const filled = schema ? [...filledFields(schema)] : [];
  const picked = filled.some(([, by]) => by === 'name') && filled.every(([f]) => step.params[f]);
  return picked && typeof step.params.name === 'string' ? step.params.name : '';
}

/**
 * A rule about a module's problems that acts on one of its things should watch that thing only:
 * another server failing must not restart this one. So the name picked in the action goes into
 * "Mentions", where it can still be changed.
 */
export function watchPicked(trigger: Trigger, before: Step, after: Step, known: Known): Trigger {
  if (trigger.kind !== 'problem' || after.kind !== 'action') return trigger;
  const module = known.options.actions.find((a) => a.key === after.action)?.moduleName;
  if (!module || trigger.source !== module) return trigger;
  const [was, now] = [pickedName(before, known), pickedName(after, known)];
  if (was === now) return trigger;
  const rest =
    was && trigger.contains.startsWith(was)
      ? trigger.contains.slice(was.length).trimStart()
      : trigger.contains;
  // Something else was typed there: leave it.
  if (was && rest === trigger.contains) return trigger;
  return { ...trigger, contains: [now, rest].filter(Boolean).join(' ') };
}

export const newStep = {
  notify: (): Extract<Step, { kind: 'notify' }> => ({
    kind: 'notify',
    title: '',
    body: '',
    severity: 'info',
    channelIds: [],
  }),
  action: (action = ''): Step => ({ kind: 'action', action, target: null, params: {} }),
  screen: (): Step => ({ kind: 'screen', screen: '', show: { boardId: 0 } }),
};
export const newTrigger: Record<TriggerKind, () => Trigger> = {
  problem: () => ({ kind: 'problem', source: '', contains: '', when: 'starts', forMin: 1 }),
  status: () => ({ kind: 'status', subject: '', state: 'down', forMin: 2 }),
  alert: () => ({ kind: 'alert', ruleId: 0, when: 'fired' }),
  event: () => ({ kind: 'event', type: '', match: {} }),
  time: () => ({ kind: 'time', at: '08:00', days: EVERY_DAY }),
};

const blank = (trigger: Trigger, steps: Step[]): AutomationInput => ({
  name: '',
  enabled: true,
  trigger,
  steps,
  cooldownMin: 5,
  approved: false,
});
export const newAutomation = () => blank(newTrigger.problem(), [newStep.notify()]);

/** Ideas that work with what is installed here and that no automation covers yet. */
export function suggestions(
  options: Options,
  have: Automation[],
): { id: string; draft: AutomationInput }[] {
  const has = (key: string) => options.actions.some((a) => a.key === key);
  const event = (type: string) => options.events.some((e) => e.type === type);
  const amp = options.actions.find((a) => a.key === 'amp.restart')?.moduleName;
  const problem = (source: string): Extract<Trigger, { kind: 'problem' }> => ({
    kind: 'problem',
    source,
    contains: '',
    when: 'starts',
    forMin: source ? 0 : 1,
  });
  const on = (type: string, match: Record<string, string> = {}): Trigger => ({
    kind: 'event',
    type,
    match,
  });
  const all: { id: string; draft: AutomationInput; when?: boolean }[] = [
    { id: 'problem', draft: blank(problem(''), [newStep.notify()]) },
    {
      id: 'game',
      when: amp !== undefined && options.sources.includes(amp),
      // Picking the server puts its name in front: "Midgard failed" (see `watchPicked`).
      draft: blank({ ...problem(amp ?? ''), contains: 'failed' }, [
        newStep.action('amp.restart'),
        { ...newStep.notify(), severity: 'warning', body: '{result}' },
      ]),
    },
    {
      id: 'race',
      when: event('session.started'),
      draft: blank(on('session.started', { session: 'Race' }), [newStep.screen()]),
    },
    {
      id: 'power',
      when: event('power.lost') && has('home-assistant.scene'),
      draft: blank(on('power.lost'), [newStep.action('home-assistant.scene')]),
    },
  ];
  const same = (a: Trigger, b: Trigger) =>
    (a.kind === 'problem' && b.kind === 'problem' && a.source === b.source) ||
    (a.kind === 'event' && b.kind === 'event' && a.type === b.type);
  return all.filter((s) => s.when !== false && !have.some((h) => same(h.trigger, s.draft.trigger)));
}
