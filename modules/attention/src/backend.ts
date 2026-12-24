import {
  defineModule,
  type ActionResult,
  type AttentionEntry,
  type AttentionList,
  type Json,
  type Sdk,
} from '@colony/sdk';
import { MAX_HIDDEN, prune, split, type HiddenMap, type HideFor, type ListData } from './hidden.ts';

/**
 * Needs attention: what the core and every module find wrong (`sdk.attention`), less what
 * admins hid. The finding is done there; this module keeps the hidden lines (kv `hidden`) and
 * draws the list.
 */

const KV = 'hidden';

/** Changes to the hidden lines, one after the other. */
let queue: Promise<unknown> = Promise.resolve();
function change(sdk: Sdk, fn: (h: HiddenMap) => HiddenMap): Promise<HiddenMap> {
  const next = queue.then(async () => {
    const before = ((await sdk.kv.get(KV)) ?? {}) as unknown as HiddenMap;
    const after = fn(before);
    if (after !== before) await sdk.kv.set(KV, after as unknown as Json);
    return after;
  });
  queue = next.catch(() => {});
  return next;
}

/** Problems are only known to be gone when everything answered. */
const keysOf = (l: AttentionList) =>
  l.unchecked.length || l.more ? null : new Set(l.items.map((i) => i.key));

async function list(sdk: Sdk): Promise<ListData> {
  const l = await sdk.attention.list();
  const hidden = await change(sdk, (h) => prune(h, keysOf(l), Date.now()));
  return { ...split(l.items, hidden), more: l.more, unchecked: l.unchecked, watching: l.watching };
}

const fail = (message: string): ActionResult => ({ ok: false, message });

export default defineModule({
  onEnable(sdk) {
    // "Until it's fixed" has to notice that it was, also while no board is open.
    sdk.schedule.every(
      '5m',
      async () => {
        const hidden = ((await sdk.kv.get(KV)) ?? {}) as unknown as HiddenMap;
        if (Object.values(hidden).some((h) => h.for === 'fixed')) await list(sdk);
      },
      { name: 'hidden' },
    );
  },

  widgets: {
    list: (_options, { sdk }) => list(sdk),
  },

  actions: {
    async hide(_target, params, { sdk }) {
      const key = String(params.key);
      const item = (await sdk.attention.list()).items.find((i) => i.key === key);
      if (!item) return fail("That isn't a problem any more.");
      let full = false;
      await change(sdk, (h) => {
        full = !Object.hasOwn(h, key) && Object.keys(h).length >= MAX_HIDDEN;
        if (full) return h;
        return { ...h, [key]: { for: params.for as HideFor, at: Date.now(), title: item.title } };
      });
      return full
        ? fail(`At most ${MAX_HIDDEN} lines can be hidden. Show some again first.`)
        : { ok: true, message: `Hidden: ${item.title}` };
    },
    async show(_target, params, { sdk }) {
      await change(sdk, ({ [String(params.key)]: _gone, ...rest }) => rest);
      return { ok: true };
    },
  },

  services: {
    'attention-hidden': {
      /** The keys of the lines that are hidden now, so that they stay hidden elsewhere too. */
      async keys(_args, { sdk }) {
        return Object.keys(await change(sdk, (h) => prune(h, null, Date.now())));
      },
    },
  },

  mock: { widgets: { list: () => sample() } },
});

/** Sample data for mock mode (module development and screenshots). */
function sample(): ListData {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const items: AttentionEntry[] = [
    {
      key: 'pulse:1',
      title: 'Photos is down',
      detail: 'photos.example.com: connection refused',
      severity: 'critical',
      since: ago(12),
      href: '/m/pulse/overview',
      source: 'Pulse',
    },
    {
      key: 'docker:container:a/db',
      title: 'paperless-db on nas-01 keeps restarting',
      detail: 'Restarting (1) 20 seconds ago',
      severity: 'critical',
      href: '/m/docker/containers?q=paperless-db',
      source: 'Docker',
    },
    {
      key: 'hosts:disk:a:/data',
      title: '/data on nas-01 is 91% full',
      detail: '358 GB left of 4 TB',
      severity: 'warning',
      href: '/devices/1',
      source: 'Host stats',
    },
  ];
  return { items, more: 0, unchecked: [], watching: 42, hidden: [] };
}
