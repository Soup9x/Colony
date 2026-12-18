/**
 * Hello: the reference module for colonyApi 1. It uses every part of the SDK, so it doubles
 * as living documentation (docs/MODULES.md links here) and as the contract test's subject.
 *
 * Map of what is used where:
 *   lifecycle hooks ......... onInstall / onEnable / onDisable / onUpgrade / onUninstall
 *   settings + migration .... settings.get, settings.onChange, migrateSettings
 *   storage ................. db (migrations/001_greetings.sql), kv (with TTL), secrets
 *   outside world ........... http.fetch (status URL, integration test)
 *   time .................... schedule.every, schedule.cron, format
 *   hub ..................... status, events (publish + subscribe), metrics, jobs, notify
 *   inventory ............... devices.list / devices.get
 *   contributions ........... widgets (+ mock), deviceSections, actions, search, lookups, integrations,
 *                             services
 */
import { defineModule, type Json, type Sdk } from '@colony/sdk';

export interface HelloSettings {
  greeting: string;
  statusUrl?: string;
  apiToken?: string;
}

export interface GreetingData {
  text: string;
  count: number;
  lastName: string | null;
  lastAt: string | null;
  gadgets: number;
  /** Name of the bound Hello endpoint, if any. */
  endpoint: string | null;
}

/** What the device page section shows. */
export interface DeviceData {
  greeting: string;
  greetings: number;
}

async function greet(sdk: Sdk, name: string) {
  await sdk.db.query('INSERT INTO greetings (name) VALUES ($1)', [name]);
  const { rows } = await sdk.db.query<{ count: string }>('SELECT count(*) FROM greetings');
  const count = Number(rows[0]?.count ?? 0);
  await sdk.kv.set('last', { name, at: new Date().toISOString() }, { ttlSec: 7 * 86_400 });
  await sdk.events.publish('hello.greeted', { name, count });
  await sdk.metrics.write([{ key: 'hello.greetings', value: count, tags: { name } }]);
  sdk.log.debug('greeted', { name, count });
  return count;
}

/** Check the optional status URL and report the result as this module's status. */
async function checkStatus(sdk: Sdk) {
  const { statusUrl, apiToken } = await sdk.settings.get<HelloSettings>();
  if (!statusUrl) {
    await sdk.status.set({ state: 'up' });
    return;
  }
  try {
    const res = await sdk.http.fetch(statusUrl, {
      timeoutMs: 5_000,
      headers: apiToken ? { authorization: `Bearer ${apiToken}` } : {},
    });
    await sdk.status.set(
      res.ok ? { state: 'up' } : { state: 'degraded', reason: `Status URL answered ${res.status}` },
    );
  } catch (e) {
    await sdk.status.set({ state: 'down', reason: (e as Error).message });
  }
}

export default defineModule({
  async onInstall(sdk) {
    // A per-install secret, stored encrypted by the core.
    await sdk.secrets.set('instance-token', crypto.randomUUID());
    await sdk.kv.set('installedAt', new Date().toISOString());
    sdk.log.info('installed');
  },

  async onEnable(sdk) {
    // Core events (a module never receives the events it published itself).
    sdk.events.subscribe('device.*', async (e) => {
      const seen = ((await sdk.kv.get<number>('deviceEvents')) ?? 0) + 1;
      await sdk.kv.set('deviceEvents', seen);
      sdk.log.debug('device event', { type: e.type, subject: e.subject });
    });
    sdk.settings.onChange(() => void checkStatus(sdk));
    sdk.schedule.every('1m', () => checkStatus(sdk), { name: 'status-check' });
    sdk.schedule.cron('0 3 * * *', () => sdk.jobs.enqueue('tally'), { name: 'nightly-tally' });
    await checkStatus(sdk);
    sdk.log.info('enabled', { mock: sdk.mock });
  },

  onDisable(sdk) {
    sdk.log.info('disabled');
  },

  onUpgrade(sdk, { from, to }) {
    sdk.log.info('upgraded', { from, to });
  },

  async onUninstall(sdk) {
    await sdk.secrets.delete('instance-token');
  },

  // 0.x called the greeting "word".
  migrateSettings(_from, _to, settings) {
    const { word, ...rest } = settings;
    return word !== undefined && rest.greeting === undefined ? { ...rest, greeting: word } : rest;
  },

  // Data for the device page section (manifest deviceSections[].provider = "device").
  deviceSections: {
    async device(_device, { sdk }): Promise<DeviceData> {
      const { greeting } = await sdk.settings.get<HelloSettings>();
      const { rows } = await sdk.db.query<{ count: string }>('SELECT count(*) FROM greetings');
      return { greeting, greetings: Number(rows[0]?.count ?? 0) };
    },
  },

  widgets: {
    async greeting(options, { sdk, integration }): Promise<GreetingData> {
      const { greeting } = await sdk.settings.get<HelloSettings>();
      const { rows } = await sdk.db.query<{ count: string }>('SELECT count(*) FROM greetings');
      const last = await sdk.kv.get<{ name: string; at: string }>('last');
      const gadgets = await sdk.devices.list({ typeId: 'hello.gadget' });
      return {
        text: `${greeting}, ${typeof options.name === 'string' ? options.name : 'world'}!`,
        count: Number(rows[0]?.count ?? 0),
        lastName: last?.name ?? null,
        lastAt: last ? sdk.format.relative(last.at) : null,
        gadgets: gadgets.length,
        // Bound to a Hello endpoint (Integrations page → widget settings): show which one.
        endpoint: integration?.name ?? null,
      };
    },
  },

  mock: {
    widgets: {
      greeting: (options): GreetingData => ({
        text: `Hello, ${typeof options.name === 'string' ? options.name : 'world'}!`,
        count: 42,
        lastName: 'Ada',
        lastAt: '3 min ago',
        gadgets: 2,
        endpoint: null,
      }),
    },
  },

  actions: {
    async greet(_target, params, { sdk }) {
      const name = String(params.name);
      const count = await greet(sdk, name);
      return { ok: true, message: `Said hello to ${name} (greeting #${count}).`, data: { count } };
    },
    async reset(_target, _params, { sdk, actor }) {
      const { rowCount } = await sdk.db.query('DELETE FROM greetings');
      await sdk.kv.delete('last');
      await sdk.notify({
        title: 'Hello greetings were reset',
        body: `${rowCount} greetings removed${actor?.id ? ' by an admin' : ''}.`,
        severity: 'info',
        dedupKey: 'hello.reset',
      });
      return { ok: true, message: `Removed ${rowCount} greetings.` };
    },
    async inspect(target, _params, { sdk }) {
      const id = Number(target?.split(':')[1]);
      const device = await sdk.devices.get(id);
      if (!device) return { ok: false, message: `No device ${target}.` };
      return {
        ok: true,
        message: `${device.name} (${device.typeId ?? 'no type'}) at ${device.address ?? 'no address'}.`,
        data: { id: device.id, tags: device.tags },
      };
    },
  },

  async search(query, { sdk }) {
    const { rows } = await sdk.db.query<{ name: string }>(
      'SELECT DISTINCT name FROM greetings WHERE name ILIKE $1 ORDER BY name LIMIT 5',
      [`%${query.replace(/[%_\\]/g, '\\$&')}%`],
    );
    // Choosing a result greets that name again: the action and its params come with it.
    return rows.map((r) => ({
      title: `Greet ${r.name} again`,
      subtitle: 'Hello',
      icon: 'hand',
      actionId: 'greet',
      params: { name: r.name },
    }));
  },

  // Settings lookups: the Greeting widget's "Name" field (x-colony-lookup: "greeted").
  lookups: {
    async greeted(query, { sdk }) {
      const { rows } = await sdk.db.query<{ name: string; n: string }>(
        'SELECT name, count(*) AS n FROM greetings WHERE name ILIKE $1 GROUP BY name ORDER BY n DESC LIMIT 8',
        [`%${query.replace(/[%_\\]/g, '\\$&')}%`],
      );
      return rows.map((r) => ({
        label: r.name,
        detail: r.n === '1' ? 'Greeted once' : `Greeted ${r.n} times`,
        value: { name: r.name },
      }));
    },
  },

  jobs: {
    async tally(_data, { sdk, progress }) {
      await progress(0.1, 'Counting');
      const { rows } = await sdk.db.query<{ name: string; n: string }>(
        'SELECT name, count(*) AS n FROM greetings GROUP BY name ORDER BY n DESC',
      );
      await progress(0.9, 'Saving');
      const tally: Record<string, Json> = {};
      for (const r of rows) tally[r.name] = Number(r.n);
      await sdk.kv.set('tally', tally);
      await progress(1);
      return { names: rows.length };
    },
  },

  integrations: {
    endpoint: {
      async test(config, secrets, { sdk }) {
        try {
          // config.url's host is allowed by "integration" in permissions.network.
          const res = await sdk.http.fetch(String(config.url), {
            timeoutMs: 5_000,
            ...(secrets.token ? { headers: { authorization: `Bearer ${secrets.token}` } } : {}),
          });
          return res.ok ? { state: 'up' } : { state: 'down', reason: `HTTP ${res.status}` };
        } catch (e) {
          return { state: 'down', reason: (e as Error).message };
        }
      },
    },
  },

  services: {
    // Other modules call this with sdk.services.call('hello-greeter@1', 'greet', { name }).
    'hello-greeter': {
      async greet(args, { sdk }) {
        const name =
          args && typeof args === 'object' && !Array.isArray(args) && typeof args.name === 'string'
            ? args.name
            : 'stranger';
        return { count: await greet(sdk, name) };
      },
    },
  },
});
