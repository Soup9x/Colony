import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WidgetType } from '../api.js';
import type * as Api from '../api.js';
import { defaultIntegration, startingIntegration } from './integrationChoice.js';

const get = vi.fn();
vi.mock('../api.js', async (original) => ({
  ...(await original<typeof Api>()),
  get: (path: string) => get(path) as unknown,
}));

const widget = (extra: Partial<WidgetType>) =>
  ({ key: 'media.w', moduleId: 'media', id: 'w', name: 'W', sizes: [], ...extra }) as WidgetType;
const choices = [
  { id: 1, name: 'A Jellyfin', type: 'media.jellyfin' },
  { id: 2, name: 'B Plex', type: 'media.plex' },
  { id: 3, name: 'C Plex', type: 'media.plex' },
  { id: 4, name: 'Other', type: 'other.plex' },
];

describe('defaultIntegration', () => {
  it('takes the first integration of the type listed first', () => {
    const w = widget({ integrationTypes: ['plex', 'jellyfin'] });
    expect(defaultIntegration(w, choices)).toBe(2);
    expect(defaultIntegration(w, choices.slice(0, 1))).toBe(1);
  });

  it("follows another module's type", () => {
    expect(defaultIntegration(widget({ integrationTypes: ['other.plex'] }), choices)).toBe(4);
  });

  it('is null when nothing fits', () => {
    expect(defaultIntegration(widget({ integrationTypes: ['sonarr'] }), choices)).toBeNull();
    expect(defaultIntegration(widget({}), choices)).toBeNull();
  });

  it('leaves optional links and combining widgets alone', () => {
    expect(defaultIntegration(widget({ integrationTypes: ['*'] }), choices)).toBeNull();
    const all = widget({ integrationTypes: ['plex'], combinesIntegrations: true });
    expect(defaultIntegration(all, choices)).toBeNull();
  });
});

describe('startingIntegration', () => {
  // In braces: Vitest calls a function returned from beforeEach as its cleanup.
  beforeEach(() => {
    get.mockReset();
  });

  it('reads the integrations afresh, so one just set up counts', async () => {
    const qc = new QueryClient();
    const w = widget({ integrationTypes: ['plex'] });
    get.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: choices });
    expect(await startingIntegration(qc, w)).toBeNull();
    expect(await startingIntegration(qc, w)).toBe(2);
  });

  it('asks nothing for a widget without integrations, and survives a failure', async () => {
    const qc = new QueryClient();
    expect(await startingIntegration(qc, widget({}))).toBeNull();
    expect(get).not.toHaveBeenCalled();
    get.mockRejectedValue(new Error('offline'));
    expect(await startingIntegration(qc, widget({ integrationTypes: ['plex'] }))).toBeNull();
  });
});
