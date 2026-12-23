import type { AttentionEntry, AttentionList, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import module from './backend.ts';
import type { ListData } from './hidden.ts';

const manifest = manifestJson as unknown as Manifest;
const entry = (key: string, over: Partial<AttentionEntry> = {}): AttentionEntry => ({
  key,
  title: `${key} is broken`,
  severity: 'critical',
  source: 'Test',
  ...over,
});

function setup() {
  const wrong: Partial<AttentionList> = { items: [entry('a'), entry('b')], watching: 9 };
  const core = createFakeCore(module, { manifest, attention: () => wrong });
  const list = async () => (await core.widget('list')) as ListData;
  const keys = async () => (await list()).items.map((i) => i.key);
  return { core, wrong, list, keys };
}

describe('needs attention', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const later = (min: number) => vi.setSystemTime(Date.now() + min * 60_000);

  it('lists what the core reports', async () => {
    const { list } = setup();
    expect(await list()).toMatchObject({
      items: [{ key: 'a' }, { key: 'b' }],
      watching: 9,
      unchecked: [],
      hidden: [],
    });
  });

  it('hides a line for a day, and shows it again when asked', async () => {
    const { core, list, keys } = setup();
    expect(await core.action('hide', null, { key: 'a', for: 'day' })).toMatchObject({ ok: true });
    expect(await list()).toMatchObject({
      items: [{ key: 'b' }],
      hidden: [{ key: 'a', title: 'a is broken', for: 'day', now: true }],
    });
    await core.action('show', null, { key: 'a' });
    expect(await keys()).toEqual(['a', 'b']);
    await core.action('hide', null, { key: 'a', for: 'day' });
    later(23 * 60);
    expect(await keys()).toEqual(['b']);
    later(61);
    expect(await keys()).toEqual(['a', 'b']);
  });

  it("until it's fixed: a short gap doesn't count, a fix does, with no board open", async () => {
    const { core, wrong, keys } = setup();
    await core.start();
    await core.action('hide', null, { key: 'a', for: 'fixed' });
    wrong.items = [entry('b')];
    await core.runSchedules();
    later(5);
    wrong.items = [entry('a'), entry('b')];
    expect(await keys()).toEqual(['b']); // it was only gone for 5 minutes
    wrong.items = [entry('b')];
    await core.runSchedules();
    later(11);
    await core.runSchedules();
    wrong.items = [entry('a'), entry('b')];
    expect(await keys()).toEqual(['a', 'b']);
  });

  it("doesn't take a module that didn't answer for a fix", async () => {
    const { core, wrong, keys } = setup();
    await core.action('hide', null, { key: 'a', for: 'fixed' });
    wrong.items = [];
    wrong.unchecked = ['Docker'];
    await keys();
    later(60);
    await keys();
    wrong.items = [entry('a')];
    wrong.unchecked = [];
    expect(await keys()).toEqual([]);
  });

  it('always: stays hidden, also when it comes back', async () => {
    const { core, wrong, list, keys } = setup();
    await core.action('hide', null, { key: 'a', for: 'always' });
    wrong.items = [];
    later(60 * 24 * 30);
    expect(await list()).toMatchObject({
      items: [],
      hidden: [{ title: 'a is broken', now: false }],
    });
    wrong.items = [entry('a')];
    expect(await keys()).toEqual([]);
  });

  it('tells other modules which lines are hidden', async () => {
    const { core } = setup();
    await core.action('hide', null, { key: 'a', for: 'day' });
    await core.action('hide', null, { key: 'b', for: 'always' });
    expect(await core.service('attention-hidden', 'keys')).toEqual(['a', 'b']);
    later(24 * 60 + 1);
    expect(await core.service('attention-hidden', 'keys')).toEqual(['b']);
  });

  it("refuses to hide what isn't there", async () => {
    const { core } = setup();
    expect(await core.action('hide', null, { key: 'zzz', for: 'day' })).toMatchObject({
      ok: false,
    });
  });
});
