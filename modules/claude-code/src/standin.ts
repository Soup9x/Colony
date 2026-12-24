/** What Claude Code sends, in the shapes its real 2.1 releases were seen to use. For the tests. */

import type { Json } from '@colony/sdk';

export type Attrs = Record<string, string | number | boolean>;

const value = (v: string | number | boolean): Json =>
  typeof v === 'string'
    ? { stringValue: v }
    : typeof v === 'number'
      ? { intValue: v }
      : { boolValue: v };

/** An OTLP/JSON batch of events. */
export const batch = (...events: Attrs[]): Json => ({
  resourceLogs: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] },
      scopeLogs: [
        {
          scope: { name: 'com.anthropic.claude_code.events' },
          logRecords: events.map((e) => ({
            body: { stringValue: `claude_code.${e['event.name']}` },
            attributes: Object.entries(e).map(([key, v]) => ({ key, value: value(v) })),
          })),
        },
      ],
    },
  ],
});

export const event = (name: string, more: Attrs = {}): Attrs => ({
  'event.name': name,
  'event.timestamp': new Date().toISOString(),
  'session.id': 's1',
  'user.email': 'someone@example.com',
  'prompt.id': 'p1',
  'vcs.repository.name': 'colony',
  ...more,
});

let n = 0;
export const reply = (more: Attrs = {}) =>
  event('api_request', {
    query_source: 'repl_main_thread',
    request_id: `req_${++n}`,
    model: 'claude-opus-5-6',
    input_tokens: '100',
    output_tokens: '200',
    cache_read_tokens: '5000',
    cache_creation_tokens: '300',
    cost_usd_micros: '12000',
    ...more,
  });

export const hook = (name: string, more: Record<string, Json> = {}) => ({
  hook_event_name: name,
  session_id: 's1',
  prompt_id: 'p1',
  cwd: 'C:\\Users\\someone\\src\\Colony',
  transcript_path: '/home/someone/.claude/projects/x.jsonl',
  ...more,
});
