import { expect, it } from 'vitest';
import {
  newStep,
  suggestions,
  watchPicked,
  type Known,
  type Options,
  type Step,
} from './automations.js';

const options: Options = {
  events: [],
  sources: ['Games'],
  actions: [
    {
      key: 'amp.restart',
      name: 'Restart game server',
      moduleId: 'amp',
      moduleName: 'Games',
      target: 'integration',
      available: true,
      paramsSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', 'x-colony-lookup': 'power', 'x-colony-lookup-fills': ['server'] },
          server: { type: 'string' },
        },
      },
    },
  ],
};
const known = { options } as Known;
const restart = (params: Record<string, unknown>): Step => ({
  ...(newStep.action('amp.restart') as Extract<Step, { kind: 'action' }>),
  params,
});

it('watches only the server that the action restarts', () => {
  const { trigger } = suggestions(options, []).find((s) => s.id === 'game')!.draft;
  const typed = restart({ name: 'Mid' });
  const one = restart({ name: 'Midgard', server: 'a-1' });
  const other = restart({ name: 'Asgard', server: 'b-2' });
  const contains = (t: typeof trigger) => (t.kind === 'problem' ? t.contains : null);

  expect(contains(watchPicked(trigger, restart({}), typed, known))).toBe('failed');
  const picked = watchPicked(trigger, typed, one, known);
  expect(contains(picked)).toBe('Midgard failed');
  // Typing again lets go of it, and another pick takes its place.
  const cleared = watchPicked(picked, one, typed, known);
  expect(contains(cleared)).toBe('failed');
  expect(contains(watchPicked(cleared, typed, other, known))).toBe('Asgard failed');
  // Changed by hand, or about something else: left alone.
  const own = { ...picked, contains: 'valheim' } as typeof trigger;
  expect(watchPicked(own, one, other, known)).toBe(own);
  const elsewhere = { ...trigger, source: 'Docker' } as typeof trigger;
  expect(watchPicked(elsewhere, typed, one, known)).toBe(elsewhere);
});
