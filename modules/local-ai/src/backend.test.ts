import type { WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpHandler, type FakeHttpResponse } from '@colony/sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import mod, { type ChatData } from './backend.ts';
import { history, LIMITS, withoutThoughts, type Answer, type ChatView } from './chats.ts';

const HOST = 'ai.lan:11434';

function setup(kind: 'ollama' | 'openai', http: FakeHttpHandler, config = {}) {
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    integrationHosts: [HOST],
    http,
  });
  const integration: WidgetIntegration = {
    id: 7,
    type: `local-ai.${kind}`,
    name: 'AI box',
    config: { url: `http://${HOST}`, ...config },
    secrets: { apiKey: 'k3y' },
  };
  // Chats are per widget; the fake core always says "test-widget", so each test starts anew.
  const widgetId = 'test-widget';
  const view = (from = 0) =>
    core.widget('chat', {}, integration, { view: 'chat', from: String(from) }) as Promise<ChatView>;
  return {
    core,
    integration,
    view,
    clear: () => core.action('clear', null, { widgetId }),
    stop: () => core.action('stop', null, { widgetId }),
    ask: (text: string, more = {}, id = widgetId) =>
      core.action(
        'ask',
        'integration:7',
        { widgetId: id, text, model: 'llama3.2', ...more },
        integration,
      ),
    /** The conversation once nothing is being answered any more. */
    settled: async () => {
      await vi.waitFor(async () => expect((await view()).busy).toBe(false));
      return view();
    },
    sent: (i = -1) => JSON.parse(core.httpCalls.at(i)!.body!),
  };
}

const lines = (...list: unknown[]) => list.map((o) => `${JSON.stringify(o)}\n`);
const events = (...list: unknown[]) =>
  list.map((o) => `data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`);
const word = (content: string) => ({ message: { role: 'assistant', content }, done: false });
const END = { message: { content: '' }, done: true, eval_count: 30, eval_duration: 2e9 };

describe('Ollama', () => {
  it('collects the answer, wherever the pieces are cut', async () => {
    const whole = lines(word('Hello'), word(' the\nre ✓'), END).join('');
    const t = setup('ollama', () => ({
      chunks: [whole.slice(0, 20), whole.slice(20, 71), whole.slice(71)],
    }));
    await t.clear();
    expect(await t.ask(' Hi? ', { instructions: 'Be brief.' })).toEqual({ ok: true });
    const v = await t.settled();
    expect(v.messages).toMatchObject([
      { role: 'user', text: 'Hi?' },
      {
        role: 'assistant',
        text: 'Hello the\nre ✓',
        model: 'llama3.2',
        state: 'done',
        tokensPerSec: 15,
      },
    ]);
    expect(t.core.httpCalls[0]).toMatchObject({
      url: `http://${HOST}/api/chat`,
      method: 'POST',
      headers: { authorization: 'Bearer k3y' },
    });
    expect(t.sent()).toEqual({
      model: 'llama3.2',
      stream: true,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi?' },
      ],
    });

    // The next question brings the conversation along, and only what's new is fetched.
    await t.ask('And now?');
    await t.settled();
    expect(t.sent().messages.map((m: { content: string }) => m.content)).toEqual([
      'Hi?',
      'Hello the\nre ✓',
      'And now?',
    ]);
    expect(await t.view(3)).toMatchObject({ id: v.id, from: 3, total: 4, messages: [{}] });
  });

  it("passes on Ollama's own errors, before and in the middle of an answer", async () => {
    const answers: FakeHttpResponse[] = [
      { status: 404, body: '{"error":"model \\"llama3.2\\" not found, try pulling it first"}' },
      { chunks: lines(word('One'), { error: 'out of memory' }) },
      { chunks: lines(word('Two')) },
    ];
    const t = setup('ollama', () => answers.shift()!);
    await t.clear();
    for (const [text, error] of [
      ['', /try pulling it first/],
      ['One', /Ollama: out of memory/],
      ['Two', /broke off/],
    ] as const) {
      await t.ask('Go');
      const last = (await t.settled()).messages.at(-1);
      expect(last).toMatchObject({ state: 'error', text, error: expect.stringMatching(error) });
    }
  });

  it('shows that it is thinking, one question at a time, and stops when asked', async () => {
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    const t = setup('ollama', () => ({
      chunks: (async function* () {
        yield* lines({ message: { content: '', thinking: 'Hmm' }, done: false });
        await gate;
        yield* lines(word('Well'));
        await new Promise(() => {});
      })(),
    }));
    await t.clear();
    await t.ask('Go');
    const state = async () => ((await t.view()).messages.at(-1) as Answer).state;
    await vi.waitFor(async () => expect(await state()).toBe('thinking'));
    expect(await t.ask('Again')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/still being answered/),
    });
    go();
    await vi.waitFor(async () => expect(await state()).toBe('writing'));
    await t.stop();
    expect(await t.view()).toMatchObject({
      busy: false,
      messages: [{}, { state: 'stopped', text: 'Well' }],
    });
    await t.clear();
    expect(await t.view()).toMatchObject({ total: 0, messages: [] });
  });

  it('gives the board the models, never the chat', async () => {
    const t = setup('ollama', (r) =>
      r.url.endsWith('/api/tags')
        ? {
            body: JSON.stringify({
              models: [
                { name: 'gemma4:latest', capabilities: ['completion', 'vision'] },
                { name: 'sorter:latest', capabilities: ['embedding'] },
                { name: 'nomic-embed-text:latest' },
              ],
            }),
          }
        : { chunks: lines(word('secret answer'), END) },
    );
    await t.clear();
    await t.ask('secret question');
    await t.settled();
    const data = (await t.core.widget('chat', {}, t.integration)) as ChatData;
    expect(data).toEqual({
      integrationId: 7,
      server: 'AI box',
      models: ['gemma4:latest'],
      model: 'gemma4:latest',
    });
    const named = (model: string) => t.core.widget('chat', { model }, t.integration);
    expect(await named('gemma4')).toMatchObject({ model: 'gemma4:latest' });
    expect(await named('other')).toMatchObject({ model: 'other' });
    // Nothing of it is stored or logged either.
    expect(JSON.stringify([[...t.core.kv], t.core.logs, t.core.published])).not.toContain('secret');
  });
});

describe('OpenAI-compatible', () => {
  it('reads server-sent events, with or without /v1 in the address', async () => {
    const delta = (d: object, finish_reason: string | null = null) => ({
      choices: [{ delta: d, finish_reason }],
    });
    const t = setup(
      'openai',
      () => ({
        chunks: [
          ': keep-alive\n\n',
          ...events(
            delta({ role: 'assistant', reasoning_content: 'Hmm' }),
            delta({ content: 'Hi ' }),
            delta({ content: 'there' }),
            delta({}, 'length'),
            { choices: [], usage: {} },
            '[DONE]',
          ),
        ],
      }),
      { url: `http://${HOST}/v1/` },
    );
    await t.clear();
    await t.ask('Hello');
    expect((await t.settled()).messages.at(-1)).toMatchObject({
      text: 'Hi there',
      state: 'done',
      cutOff: true,
    });
    expect(t.core.httpCalls[0]!.url).toBe(`http://${HOST}/v1/chat/completions`);
  });

  it('explains errors in either form', async () => {
    const answers: FakeHttpResponse[] = [
      { status: 401, body: '' },
      { status: 503, body: '{"error":{"message":"Loading model"}}' },
      { chunks: events({ error: { message: 'context is full' } }) },
      { chunks: events({ choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]') },
    ];
    const t = setup('openai', () => answers.shift()!);
    await t.clear();
    for (const error of [/refused the API key/, /Loading model/, /context is full/, /empty/]) {
      await t.ask('Go');
      expect((await t.settled()).messages.at(-1)).toMatchObject({
        state: 'error',
        error: expect.stringMatching(error),
      });
    }
  });
});

describe('Test connection', () => {
  const test = (kind: 'ollama' | 'openai', http: FakeHttpHandler) =>
    setup(kind, http).core.integrationTest(kind, { url: `http://${HOST}` });

  it('says what it found', async () => {
    const ollama = (models: unknown) => (r: { url: string }) => ({
      body: JSON.stringify(r.url.endsWith('/version') ? { version: '0.30.1' } : { models }),
    });
    expect(await test('ollama', ollama([{ name: 'a' }, { name: 'b' }]))).toEqual({
      state: 'up',
      reason: 'Ollama 0.30.1, 2 models',
    });
    expect(await test('ollama', ollama(null))).toMatchObject({
      state: 'degraded',
      reason: expect.stringMatching(/ollama pull/),
    });
    expect(await test('openai', () => ({ body: '{"data":[{"id":"m"}]}' }))).toEqual({
      state: 'up',
      reason: '1 model',
    });
  });

  it('says what is wrong', async () => {
    const down = async (reason: RegExp, http: FakeHttpHandler) =>
      expect(await test('ollama', http)).toMatchObject({
        state: 'down',
        reason: expect.stringMatching(reason),
      });
    await down(/not an Ollama server/, () => ({ body: '{"data":[]}' }));
    await down(/did not answer with JSON/, () => ({ body: '<html>' }));
    await down(/OLLAMA_HOST/, () => {
      throw new Error('Request to ai.lan:11434 failed: ECONNREFUSED');
    });
    await down(/Certificate to trust/, () => {
      throw new Error('Request to ai.lan failed: DEPTH_ZERO_SELF_SIGNED_CERT');
    });
  });
});

describe('the conversation', () => {
  const pair = (q: string, a: Partial<Answer>) => [
    { role: 'user' as const, text: q },
    { role: 'assistant' as const, text: '', model: 'm', state: 'done' as const, ...a },
  ];

  it('leaves out unanswered questions, and the oldest when it gets long', () => {
    const long = 'x'.repeat(LIMITS.historyChars / 2);
    const now = { role: 'user' as const, text: 'now' };
    const sent = (m: Parameters<typeof history>[0]) => history(m, '').map((t) => t.content);
    expect(sent([...pair('a', { text: 'b' }), ...pair('c', { state: 'error' }), now])).toEqual([
      'a',
      'b',
      'now',
    ]);
    expect(sent([...pair('old', { text: long }), ...pair('q', { text: long }), now])).toEqual([
      'q',
      long,
      'now',
    ]);
    // The question itself always goes, however long.
    expect(sent([{ ...now, text: long + long + long }])).toHaveLength(1);
  });

  it('hides thoughts left in the text', () => {
    expect(withoutThoughts('<think>hm')).toEqual({ text: '', thinking: true });
    expect(withoutThoughts('<think>hm</think>\n\nYes')).toEqual({ text: 'Yes', thinking: false });
    expect(withoutThoughts('Use <think> tags')).toMatchObject({ text: 'Use <think> tags' });
  });
});
