import { describe, expect, it } from 'vitest';
import type { Manifest } from '@colony/sdk';
import { AgentService } from './service.js';

/** Only what requiredCollectors touches; the rest is covered by routes/agents.test.ts. */
function service(manifests: Partial<Manifest>[]) {
  const deps = {
    bus: { subscribe: () => () => {} },
    enabledManifests: () => manifests as Manifest[],
  } as unknown as ConstructorParameters<typeof AgentService>[0];
  return new AgentService(deps);
}

describe('AgentService.requiredCollectors', () => {
  it('lists what enabled modules ask agents for, without heartbeat', () => {
    expect(service([]).requiredCollectors()).toEqual([]);
    expect(
      service([
        { requires: { collectors: { docker: '>=1' } } },
        { requires: { collectors: { docker: '^1', heartbeat: '>=1' } } },
        { requires: { core: '>=1.0.0' } },
      ]).requiredCollectors(),
    ).toEqual(['docker']);
  });
});
