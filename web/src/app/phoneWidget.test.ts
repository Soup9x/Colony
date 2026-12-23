// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The phone widget (public/phone/colony-widget.js) run with stand-ins for Scriptable's
 * objects. What it draws is collected as the texts on it, top to bottom.
 */
const SOURCE = readFileSync(
  new URL('../../public/phone/colony-widget.js', import.meta.url),
  'utf8',
);
const SETUP = JSON.stringify({ url: 'https://colony.example', key: 'colony_abc' });

interface Reply {
  status: number;
  body: unknown;
}

async function run(o: { keychain?: string | null; reply?: Reply | null; cache?: unknown }) {
  const texts: string[] = [];
  const files = new Map<string, string>();
  if (o.cache) files.set('/docs/colony-widget.json', JSON.stringify(o.cache));
  const sent: { url: string; headers: Record<string, string>; onRedirect: () => unknown }[] = [];
  let shown = false;
  const stack = (): object => ({
    addText: (t: string) => (texts.push(t), {}),
    addImage: () => ({}),
    addStack: stack,
    addSpacer() {},
    centerAlignContent() {},
    setPadding() {},
  });
  class Request {
    headers = {};
    response = { statusCode: 0 };
    onRedirect = () => null;
    constructor(readonly url: string) {}
    async loadString() {
      sent.push(this);
      if (!o.reply) throw new Error('offline');
      this.response.statusCode = o.reply.status;
      return JSON.stringify(o.reply.body);
    }
  }
  class DateFormatter {
    useNoDateStyle() {}
    useShortTimeStyle() {}
    string = (d: Date) => d.toISOString().slice(11, 16);
  }
  const globals = {
    Request,
    DateFormatter,
    Color: class {},
    Size: class {},
    Alert: class {},
    ListWidget: function () {
      return stack();
    },
    Font: new Proxy({}, { get: () => () => ({}) }),
    SFSymbol: { named: () => ({}) },
    Keychain: {
      contains: () => o.keychain !== null,
      get: () => o.keychain ?? SETUP,
    },
    FileManager: {
      local: () => ({
        documentsDirectory: () => '/docs',
        joinPath: (a: string, b: string) => `${a}/${b}`,
        writeString: (p: string, s: string) => void files.set(p, s),
        readString: (p: string) => files.get(p),
      }),
    },
    Script: { setWidget: () => void (shown = true), complete() {} },
    config: { runsInWidget: true },
  };
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  await new AsyncFunction(...Object.keys(globals), SOURCE)(...Object.values(globals));
  expect(shown).toBe(true);
  return { texts, sent, files };
}

const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const glance = (over: object = {}) => ({
  at: at(0),
  home: { state: 'ok', title: null, detail: null, problems: 0, unchecked: [] },
  next: { kind: 'event', title: 'Dentist', day: 'x', start: at(60), when: 'today' },
  drive: { to: 'Home', minutes: 31, usualMinutes: 24, at: at(-2) },
  ...over,
});
const ok = (body: unknown) => ({ reply: { status: 200, body } });

describe('the phone widget', () => {
  it('shows home status, what is next and the drive', async () => {
    const { texts, sent } = await run(ok(glance()));
    expect(texts).toEqual([
      'All good',
      at(60).slice(11, 16),
      'Dentist',
      'Home 31 min',
      '+7',
      expect.stringMatching(/^Updated /),
    ]);
    expect(sent[0]!.url).toBe('https://colony.example/api/v1/glance');
    expect(sent[0]!.headers).toMatchObject({ Authorization: 'Bearer colony_abc' });
    // The key never follows a redirect to somewhere else.
    expect(sent[0]!.onRedirect()).toBeNull();
  });

  it('names the worst problem and counts the rest', async () => {
    const home = {
      state: 'critical',
      title: 'Tornado Warning',
      detail: 'until 6:45 PM',
      problems: 3,
      unchecked: [],
    };
    const { texts } = await run(ok(glance({ home, next: null, drive: null })));
    expect(texts.slice(0, 2)).toEqual(['Tornado Warning', 'until 6:45 PM · +2 more']);
  });

  it('never repeats old good news, and keeps only what is still ahead', async () => {
    const cache = glance({ at: at(-90), drive: { ...glance().drive, at: at(-90) } });
    const { texts } = await run({ reply: null, cache });
    expect(texts).toEqual([
      "Can't reach Colony",
      at(60).slice(11, 16),
      'Dentist',
      expect.stringMatching(/^Updated /),
    ]);
    const past = glance({ next: { ...glance().next, start: at(-5) }, drive: null });
    expect((await run({ reply: null, cache: past })).texts).not.toContain('Dentist');
  });

  it('says what to do about a refused key, an old Colony and a missing setup', async () => {
    const first = async (o: Parameters<typeof run>[0]) => (await run(o)).texts[0];
    expect(await first({ reply: { status: 401, body: {} } })).toBe('Key not accepted');
    expect(await first({ reply: { status: 404, body: {} } })).toBe('Update Colony first');
    expect(await first({ keychain: null })).toBe('Open Scriptable to connect');
    // Not Colony: a sign-in page in front of it, say.
    expect(await first(ok('<html>'))).toBe("Can't reach Colony");
  });
});
