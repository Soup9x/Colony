import { describe, expect, it } from 'vitest';
import { readHook, readLogs, readStatus } from './reports.ts';
import { batch, event, hook, reply } from './standin.ts';

const NOW = Date.parse('2026-12-23T19:00:00Z');

describe('events', () => {
  it('reads a request, and nothing about the person', () => {
    const [e] = readLogs(batch(reply({ request_id: 'req_x' })), NOW);
    expect(e).toMatchObject({
      key: 's1',
      cloud: false,
      project: 'colony',
      what: {
        is: 'reply',
        main: true,
        request: {
          id: 'req_x',
          model: 'claude-opus-5-6',
          input: 100,
          output: 200,
          cacheRead: 5000,
          cacheWrite: 300,
          cost: 12000,
        },
      },
    });
    expect(JSON.stringify(e)).not.toContain('someone');
  });

  it('puts events on Colony’s clock, whatever the computer’s says', () => {
    const at = (s: number) => new Date(NOW - 3_600_000 + s * 1000).toISOString();
    const got = readLogs(
      batch(
        event('tool_result', { tool_use_id: 't', 'event.timestamp': at(4) }),
        event('user_prompt', { 'event.timestamp': at(0) }),
      ),
      NOW,
    );
    expect(got.map((e) => [e.what.is, NOW - e.at])).toEqual([
      ['prompt', 4000],
      ['tool-end', 0],
    ]);
    expect(got[0]!.sentAt).toBe(NOW - 3_600_000);
  });

  it('knows a cloud session by its own id', () => {
    expect(readLogs(batch(reply({ 'ccr.session.id': 'cse_1' })), NOW)[0]).toMatchObject({
      key: 'cse_1',
      cloud: true,
    });
  });

  it.each([null, 'x', [], {}, { resourceLogs: 1 }, { resourceLogs: [{ scopeLogs: [null] }] }])(
    'takes %j for no events',
    (body) => expect(readLogs(body, NOW)).toEqual([]),
  );

  it('ignores numbers that aren’t', () => {
    const [e] = readLogs(batch(reply({ input_tokens: 'many', output_tokens: '-5' })), NOW);
    expect(e!.what).toMatchObject({ request: { input: 0, output: 0 } });
  });
});

describe('hooks', () => {
  it('keeps the folder’s name, not its path or the prompt', () => {
    const h = readHook(hook('UserPromptSubmit', { prompt: 'my secret' }));
    expect(h).toMatchObject({ key: 's1', project: 'Colony', what: { is: 'prompt' } });
    expect(JSON.stringify(h)).not.toMatch(/secret|someone/);
  });
  it('tells what an agent needs', () => {
    const n = (t: string) => readHook(hook('Notification', { notification_type: t }))?.what;
    expect(n('permission_prompt')).toEqual({ is: 'waiting', for: 'permission' });
    expect(n('elicitation_dialog')).toEqual({ is: 'waiting', for: 'question' });
    expect(n('idle_prompt')).toBeUndefined();
  });
  it('doesn’t call it done while its helpers go on', () => {
    const stop = (type: string) => readHook(hook('Stop', { background_tasks: [{ type }] }))?.what;
    expect(stop('subagent')).toMatchObject({ background: true });
    expect(stop('shell')).toMatchObject({ background: false });
  });
  it.each([null, {}, { session_id: 5 }, hook('PreToolUse')])('ignores %j', (b) =>
    expect(readHook(b)).toBeNull(),
  );
});

describe('the status line', () => {
  it('reads the name, the context and the limits', () => {
    expect(
      readStatus({
        session_id: 's1',
        session_name: 'Fix the build',
        model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' },
        workspace: { project_dir: '/home/someone/colony', repo: { name: 'Colony' } },
        context_window: { used_percentage: 8 },
        rate_limits: { five_hour: { used_percentage: 23.5, resets_at: NOW / 1000 } },
      }),
    ).toMatchObject({
      key: 's1',
      title: 'Fix the build',
      project: 'Colony',
      context: 8,
      limits: { five_hour: { used: 23.5, resetsAt: NOW } },
    });
  });
  it('does without', () => {
    expect(readStatus({ session_id: 's1' })).toMatchObject({ context: null, limits: {} });
    expect(readStatus({})).toBeNull();
  });
});
