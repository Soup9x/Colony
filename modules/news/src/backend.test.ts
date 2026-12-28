import { createFakeCore, type FakeHttpRequest, type FakeHttpResponse } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import type { NewsData } from './backend.ts';
import { decodeBody, findFeed, parseFeed } from './feed.ts';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3_600_000).toUTCString();
const rss = (title: string, items: [title: string, hoursAgo: number | null, extra?: string][]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://x.example/</link>${items
    .map(
      ([t, h, extra = '']) =>
        `<item><title>${t}</title><link>https://x.example/${encodeURIComponent(t)}</link>${
          h === null ? '' : `<pubDate>${ago(h)}</pubDate>`
        }${extra}</item>`,
    )
    .join('')}</channel></rss>`;

type Answer = FakeHttpResponse | Error | Promise<FakeHttpResponse>;
/** A fresh module (it keeps what it read in memory) over a table of addresses. */
async function start(web: Record<string, Answer | ((r: FakeHttpRequest) => Answer)>) {
  vi.resetModules();
  const mod = (await import('./backend.ts')).default;
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    http: async (req) => {
      const entry = web[req.url] ?? { status: 404, body: '' };
      const r = await (typeof entry === 'function' ? entry(req) : entry);
      if (r instanceof Error) throw r;
      return { ...r, body: Buffer.from(r.body ?? '').toString('base64') };
    },
  });
  await core.start();
  const load = (options: Record<string, unknown>) =>
    core.widget('headlines', options as never) as Promise<unknown> as Promise<NewsData>;
  return {
    core,
    load,
    titles: async (o: Record<string, unknown>) => (await load(o)).items.map((i) => i.title),
  };
}

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

const A = 'https://a.example/feed';
const B = 'https://b.example/feed';

describe('the headlines widget', () => {
  it('merges the sites, newest first, and says where each headline is from', async () => {
    const { load } = await start({
      [A]: {
        body: rss('Alpha - All Posts', [
          ['a1', 1],
          ['a3', 3],
        ]),
      },
      [B]: { body: rss('Beta', [['b2', 2]]) },
    });
    const d = await load({ urls: [A, B] });
    expect(d.items.map((i) => [i.title, d.sites[i.site]!.name])).toEqual([
      ['a1', 'Alpha'],
      ['b2', 'Beta'],
      ['a3', 'Alpha'],
    ]);
    expect(d.sites.every((s) => s.problem === null && !s.pending)).toBe(true);
  });

  it('limits each site and the whole, hides words, and shows a story once', async () => {
    const { load, titles } = await start({
      [A]: {
        body: rss('A', [
          ['Car news', 1],
          ['Card games', 2],
          ['A.I. (big) day', 3],
          ['same', 4],
        ]),
      },
      [B]: {
        body: rss('B', [
          ['same', 5],
          ['other', 6],
        ]),
      },
    });
    const sites = [A, B];
    expect(await titles({ urls: sites })).toEqual([
      'Car news',
      'Card games',
      'A.I. (big) day',
      'same',
      'other',
    ]);
    expect(await titles({ urls: sites, perSite: 1 })).toEqual(['Car news', 'same']);
    expect(await titles({ urls: sites, maxTotal: 2 })).toEqual(['Car news', 'Card games']);
    expect(await load({ urls: sites, hideWords: ['CAR', 'a.i.', '(big)'] })).toMatchObject({
      hidden: 2,
      items: [{ title: 'Card games' }, { title: 'same' }, { title: 'other' }],
    });
  });

  it('keeps two stories of one site that have the same title', async () => {
    const again = '<guid>https://x.example/again</guid>';
    const body = rss('A', [
      ['Update', 1],
      ['Update', 2],
    ]).replace(/<link>https:\/\/x.example\/Update<\/link>/, again);
    const { titles } = await start({ [A]: { body } });
    expect(await titles({ urls: [A] })).toEqual(['Update', 'Update']);
  });

  it('spreads undated headlines and does not let future ones lead by more than now', async () => {
    const { load } = await start({
      [A]: {
        body: rss('A', [
          ['u1', null],
          ['u2', null],
        ]),
      },
      [B]: {
        body: rss('B', [
          ['future', -5],
          ['b4', 4],
        ]),
      },
    });
    const { items } = await load({ urls: [A, B] });
    expect(items.map((i) => i.title)).toEqual(['future', 'u1', 'b4', 'u2']);
    expect(items[0]!.date).toBe(new Date(NOW).toISOString());
    expect(items[1]!.date).toBeNull();
  });

  it('finds the feed of a site from its own address, also when its page is under www', async () => {
    const page = (href: string) => ({
      body: `<!doctype html><head><link rel="alternate" type="application/rss+xml" title="Comments" href="/comments">
        <link rel="alternate" type="application/rss+xml" title="X" href="${href}"></head>`,
      headers: { 'content-type': 'text/html' },
    });
    const { core, load } = await start({
      'https://a.example': page('https://www.a.example/rss?x=1'),
      'https://a.example/rss?x=1': { body: rss('Alpha', [['a', 1]]) },
      'https://b.example/': page('https://feeds.other.example/b'),
      'https://c.example/': { body: '<html><svg><feed></html>'.replace('<feed>', '') },
    });
    const sites = ['https://a.example', 'https://b.example/', 'https://c.example/', 'd.example'];
    const d = await load({ urls: sites });
    expect(d.items.map((i) => i.title)).toEqual(['a']);
    expect(d.sites.map((s) => s.problem)).toEqual([
      null,
      'Its feed is at another address. Enter this one instead: https://feeds.other.example/b',
      expect.stringContaining('No feed found'),
      'Enter its full address, starting with https://.',
    ]);
    // Next time it goes straight to the feed.
    vi.setSystemTime(NOW + 11 * 60_000);
    const before = core.httpCalls.length;
    await load({ urls: sites.slice(0, 1) });
    expect(core.httpCalls.slice(before).map((c) => c.url)).toEqual(['https://a.example/rss?x=1']);
  });

  it('asks a site once in 10 minutes, and only for what changed', async () => {
    const { core, load, titles } = await start({
      [A]: (req) =>
        req.headers?.['if-none-match'] === '"1"'
          ? { status: 304 }
          : { body: rss('A', [['a', 1]]), headers: { etag: '"1"' } },
    });
    await Promise.all([load({ urls: [A] }), load({ urls: [A], maxTotal: 3 })]);
    vi.setSystemTime(NOW + 9 * 60_000);
    await load({ urls: [A] });
    expect(core.httpCalls).toHaveLength(1);
    vi.setSystemTime(NOW + 11 * 60_000);
    expect(await titles({ urls: [A] })).toEqual(['a']);
    expect(core.httpCalls).toHaveLength(2);
  });

  it('keeps the last headlines when a site fails, and waits as long as it asks', async () => {
    let answer: Answer = { body: rss('Alpha', [['a', 1]]) };
    const { core, load } = await start({ [A]: () => answer });
    await load({ urls: [A] });
    answer = { status: 429, headers: { 'retry-after': '3600' } };
    vi.setSystemTime(NOW + 11 * 60_000);
    expect(await load({ urls: [A] })).toMatchObject({
      sites: [{ name: 'Alpha', problem: 'It wants to be asked less often (HTTP 429).' }],
      items: [{ title: 'a' }],
    });
    vi.setSystemTime(NOW + 60 * 60_000);
    await load({ urls: [A] });
    expect(core.httpCalls).toHaveLength(2);
    answer = Object.assign(new Error('x'), { code: 'ERR_TIMEOUT' });
    vi.setSystemTime(NOW + 72 * 60_000);
    expect((await load({ urls: [A] })).sites[0]!.problem).toBe('It didn’t answer in time.');
    answer = { body: rss('Alpha', [['b', 0]]) };
    vi.setSystemTime(NOW + 77 * 60_000);
    expect(await load({ urls: [A] })).toMatchObject({
      sites: [{ problem: null }],
      items: [{ title: 'b' }],
    });
  });

  it('does not wait for a slow site', async () => {
    let arrive!: (r: FakeHttpResponse) => void;
    const { load } = await start({
      [A]: new Promise<FakeHttpResponse>((r) => (arrive = r)),
      [B]: { body: rss('B', [['b', 1]]) },
    });
    const first = load({ urls: [A, B] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await first).toMatchObject({
      sites: [{ pending: true }, { pending: false }],
      items: [{ title: 'b' }],
    });
    arrive({ body: rss('A', [['a', 2]]) });
    await vi.advanceTimersByTimeAsync(0);
    expect((await load({ urls: [A, B] })).items).toHaveLength(2);
  });

  it('reads many sites, a few at a time', async () => {
    let now = 0;
    let most = 0;
    const slow = async (): Promise<FakeHttpResponse> => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 100));
      now--;
      return { body: rss('S', []) };
    };
    const sites = Array.from({ length: 20 }, (_, i) => `https://s${i}.example/`);
    const { load } = await start(Object.fromEntries(sites.map((s) => [s, slow])));
    const d = load({ urls: sites });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await d).sites.some((s) => s.pending)).toBe(false);
    expect(most).toBe(6);
  });

  it('says nothing is set up without sites', async () => {
    const { load } = await start({});
    expect(await load({})).toEqual({ sites: [], items: [], hidden: 0 });
  });
});

describe('feeds', () => {
  const one = (xml: string) => parseFeed(xml, 'https://x.example/feed').items[0]!;
  const inRss = (s: string) => `<rss><channel><item><title>T</title>${s}</item></channel></rss>`;

  it('picks a picture of a sensible size', () => {
    const media = (w: number) =>
      `<media:content width="${w}" url="https://i.example/${w}.jpg?a=1&amp;b=2"/>`;
    expect(one(inRss(media(140) + media(1200) + media(460))).image).toBe(
      'https://i.example/460.jpg?a=1&b=2',
    );
    expect(one(inRss(media(140) + media(300))).image).toBe('https://i.example/300.jpg?a=1&b=2');
    expect(
      one(inRss('<media:content type="video/mp4" url="/v"/><media:thumbnail url="/t"/>')).image,
    ).toBe('https://x.example/t');
    expect(one(inRss('<enclosure type="audio/mpeg" url="/a.mp3"/>')).image).toBeNull();
    expect(one(inRss('<enclosure type="image/png" url="/a.png"/>')).image).toBe(
      'https://x.example/a.png',
    );
  });

  it('finds the first real picture in the text, escaped or not', () => {
    const html =
      '<img src="/count" width="1" height="1"><p>Hi</p><img alt="x" src="/p.jpg?a=1&amp;b=2">';
    const want = 'https://x.example/p.jpg?a=1&b=2';
    expect(one(inRss(`<content:encoded><![CDATA[${html}]]></content:encoded>`)).image).toBe(want);
    const escaped = html.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    expect(one(inRss(`<description>${escaped}</description>`)).image).toBe(want);
    expect(
      one(inRss('<description>&lt;img src="javascript:x"&gt;</description>')).image,
    ).toBeNull();
  });

  it('reads Atom, with the text of a post that has no title', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><title>R</title><link rel="self" href="/feed"/><link href="https://r.example/"/>
      <entry><title/><link rel="edit" href="/no"/><link rel="alternate" href="/yes"/><updated>2026-12-27T10:00:00Z</updated>
      <content type="html">&lt;b&gt;A post&lt;/b&gt; of enough words</content></entry></feed>`;
    expect(parseFeed(xml, 'https://x.example/feed')).toEqual({
      title: 'R',
      link: 'https://r.example/',
      items: [
        {
          title: 'A post of enough words',
          link: 'https://r.example/yes',
          date: '2026-12-27T10:00:00.000Z',
          summary: null,
          image: null,
        },
      ],
    });
  });

  it('leaves out summaries that say nothing', () => {
    for (const d of ['T', 'Comments', 'Article URL: https://a.example/ Points: 9 # Comments: 0'])
      expect(one(inRss(`<description>${d}</description>`)).summary).toBeNull();
  });

  it('reads JSON Feed', () => {
    const body = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'J',
      items: [
        null,
        {
          title: 'One',
          url: '/1',
          content_html: '<img src="/1.png"><p>Some longer text here.</p>',
          date_published: '2026-12-27T10:00:00Z',
        },
      ],
    });
    expect(parseFeed(body, 'https://j.example/feed.json').items).toEqual([
      {
        title: 'One',
        link: 'https://j.example/1',
        date: '2026-12-27T10:00:00.000Z',
        summary: 'Some longer text here.',
        image: 'https://j.example/1.png',
      },
    ]);
  });

  it('decodes other encodings', () => {
    const bytes = Buffer.from(
      '<?xml version="1.0" encoding="ISO-8859-1"?><t>caf\u00e9</t>',
      'latin1',
    );
    expect(decodeBody(bytes)).toContain('café');
    expect(decodeBody(Buffer.from('é'), 'text/xml; charset=nonsense')).toBe('é');
    expect(decodeBody(Buffer.from([0xe9]), 'text/xml; charset=windows-1252')).toBe('é');
  });

  it('finds a feed whatever the order of the attributes', () => {
    expect(
      findFeed(
        `<link href='/a.xml' type="application/atom+xml" rel=alternate>`,
        'https://x.example/blog/',
      ),
    ).toBe('https://x.example/a.xml');
    expect(
      findFeed('<link rel="alternate" hreflang="de" href="/de">', 'https://x.example/'),
    ).toBeNull();
  });

  it('takes time linear in the input, however broken', () => {
    const n = 200_000;
    for (const junk of [
      '<item>',
      '<title>',
      '<link ',
      '<img src=',
      '&lt;img',
      '<media:content ',
      '<![CDATA[',
      '<link rel="alternate" ',
    ]) {
      const t = performance.now();
      const long = junk.repeat(n);
      parseFeed(`<rss><channel>${long}`, 'https://x.example/');
      parseFeed(inRss(`<description>${long}</description>`), 'https://x.example/');
      findFeed(long, 'https://x.example/');
      expect(performance.now() - t, junk).toBeLessThan(2000);
    }
  });
});
