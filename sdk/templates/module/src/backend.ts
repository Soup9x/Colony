import { defineModule } from '@colony/sdk';

interface Settings {
  greeting: string;
}

/**
 * The backend runs in its own sandboxed worker. It reaches the outside world only through
 * `sdk` (see docs/MODULES.md): settings, storage, HTTP to the hosts in manifest.json, status,
 * metrics, events and more.
 */
export default defineModule({
  async onEnable(sdk) {
    const { greeting } = await sdk.settings.get<Settings>();
    sdk.log.info('enabled', { greeting });
    await sdk.status.set({ state: 'up' });
  },

  widgets: {
    // Data provider for the "greeting" widget (manifest widgets[].data.provider).
    async greeting(_options, { sdk }) {
      const { greeting } = await sdk.settings.get<Settings>();
      return { text: greeting, updated: sdk.format.time(Date.now()) };
    },
  },

  // Used instead of the real providers when Colony runs with COLONY_MODULE_MOCK=1.
  mock: {
    widgets: {
      greeting: () => ({ text: 'Hello from mock data', updated: '12:00' }),
    },
  },
});
