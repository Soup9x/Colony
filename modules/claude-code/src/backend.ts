import {
  defineModule,
  type AttentionItem,
  type InboxAddress,
  type Json,
  type Sdk,
} from '@colony/sdk';
import { readHook, readLogs, readStatus, type LimitId } from './reports.ts';
import { applyHook, applyLog, applyStatus, see, type Seen, type Session } from './sessions.ts';
import {
  addRequests,
  changeSessions,
  costOfSessions,
  mergeLimits,
  recentSessions,
  tidy,
  usageOf,
  type Limits,
  type Sum,
} from './store.ts';

/**
 * Claude Code: which agents are working, which need someone, and what they use. Each computer
 * and cloud environment reports by itself to an address of its own (sdk.inbox); Colony asks
 * nothing and can't steer an agent.
 */

export interface AgentRow {
  state: Session['state'];
  /** Epoch ms. */
  since: number;
  /** What it is doing, needs or ran into, in a few words. */
  what: string;
  helpers: number;
  cloud: boolean;
  model: string;
  /** Empty when the widget doesn't show names. */
  project: string;
  title: string;
  machine: string;
  /** Where it can be opened: cloud sessions only. */
  url: string | null;
  context: number | null;
  tokens: number;
}

export interface AgentsData {
  connected: boolean;
  agents: AgentRow[];
  names: boolean;
}

export interface UsageData {
  connected: boolean;
  show: 'tokens' | 'cost';
  days: (Sum & { day: string })[];
  total: Sum;
  projects: (Sum & { name: string })[];
  models: (Sum & { name: string })[];
}

export interface LimitsData {
  connected: boolean;
  limits: { id: LimitId; used: number; resetsAt: number; at: number }[];
}

export interface SetupData {
  computers: (InboxAddress & { reports: ('status' | 'usage' | 'limits')[] })[];
}

const HOUR = 3_600_000;
const FAILED_FOR = 12 * HOUR;
const TOKEN_FOR = 10 * 60_000;

const NEEDS = {
  permission: 'Needs your permission',
  question: 'Has a question for you',
  input: 'Waits for your answer',
};
const ERRORS: Record<string, string> = {
  rate_limit: 'Reached a usage limit',
  authentication_failed: 'Has to sign in again',
  billing_error: 'Has a billing problem',
  account_on_hold: 'Its account is on hold',
  server_error: 'Claude had a problem answering',
};
const TOOLS: [RegExp, string][] = [
  [/^(Bash|PowerShell|Monitor)/, 'Running a command'],
  [/^(Edit|Write|NotebookEdit|MultiEdit)$/, 'Changing files'],
  [/^(Read|Grep|Glob|LS)$/, 'Reading files'],
  [/^(Agent|Task|Workflow)$/, 'Waiting for its helpers'],
  [/^Web/, 'Searching the web'],
];

function words(s: Session, v: Seen): string {
  if (v.state === 'waiting') return NEEDS[s.need ?? 'input'];
  if (v.state === 'failed') return ERRORS[s.error ?? ''] ?? 'Stopped on an error';
  if (v.state === 'done') {
    if (v.unsure) return 'Finished, or waiting for you';
    return s.interrupted ? 'Interrupted' : 'Finished';
  }
  if (v.tool) return TOOLS.find(([re]) => re.test(v.tool!))?.[1] ?? 'Using a tool';
  return v.agents ? 'Waiting for its helpers' : 'Thinking';
}

const ORDER = { waiting: 0, failed: 1, working: 2, done: 3 };

const cloudUrl = (key: string) =>
  /^(cse|session)_\w+$/.test(key)
    ? `https://claude.ai/code/${key.replace(/^cse_/, 'session_')}`
    : null;

/** "Colony on nas", for a notification or a line in Needs attention. */
const whereOf = (s: Session) =>
  [s.project && `in ${s.project}`, s.machine && `on ${s.machine}`].filter(Boolean).join(' ');

let addresses: InboxAddress[] = [];
/** Tokens of new addresses, for the setup page to show for a while; never stored. */
const tokens = new Map<string, { token: string; until: number }>();
let limits: Limits = {};

/** Messages are handled one after the other: two about one session mustn't cross. */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = turn.then(job);
  turn = mine.catch(() => {});
  return mine;
}

async function reportedKinds(sdk: Sdk, box: string): Promise<SetupData['computers'][0]['reports']> {
  return (await sdk.kv.get<SetupData['computers'][0]['reports']>(`kinds:${box}`)) ?? [];
}
const noted = new Set<string>();
/** For the setup page: which of the three parts have arrived from a computer. */
async function note(sdk: Sdk, box: string, kind: 'status' | 'usage' | 'limits') {
  if (noted.has(`${box}:${kind}`)) return;
  const have = await reportedKinds(sdk, box);
  if (!have.includes(kind)) await sdk.kv.set(`kinds:${box}`, [...have, kind]);
  noted.add(`${box}:${kind}`);
}

async function notifyWaiting(sdk: Sdk) {
  const settings = await sdk.settings.get<{ notifyWaiting?: boolean; notifyAfterMin?: number }>();
  if (settings.notifyWaiting === false) return;
  const now = Date.now();
  const after = (settings.notifyAfterMin ?? 2) * 60_000;
  const due = (s: Session) =>
    (s.state === 'waiting' || s.state === 'failed') &&
    s.notified !== s.since &&
    now - s.since >= after &&
    now - s.since < HOUR;
  const found = (await recentSessions(sdk, now - 2 * HOUR)).filter(due);
  if (!found.length) return;
  const changed = await changeSessions(
    sdk,
    found.map((s) => s.key),
    now,
    (of) => {
      // Looked at again: it may have gone on meanwhile.
      for (const { key } of found) if (due(of(key))) of(key).notified = of(key).since;
    },
  );
  for (const s of changed) {
    if (s.notified !== s.since) continue;
    const where = whereOf(s);
    await sdk.notify({
      title: `Claude ${where}: ${words(s, see(s, now)).toLowerCase()}`.slice(0, 200),
      severity: 'warning',
      dedupKey: `${s.key}:${s.since}`,
    });
  }
}

export default defineModule({
  async onEnable(sdk) {
    noted.clear();
    tokens.clear();
    addresses = await sdk.inbox.list();
    limits = (await sdk.kv.get<Limits>('limits')) ?? {};
    sdk.schedule.every('30s', () => inTurn(() => notifyWaiting(sdk)), { name: 'notify' });
    sdk.schedule.cron('20 4 * * *', () => tidy(sdk), { name: 'tidy' });
  },

  receive({ address, path, body }, { sdk }) {
    const now = Date.now();
    const from = (s: Session) => {
      s.box = address.id;
      s.machine = address.name;
    };
    return inTurn(async () => {
      if (path === 'v1/logs') {
        const events = readLogs(body, now);
        if (!events.length) return {};
        const changed = await changeSessions(
          sdk,
          [...new Set(events.map((e) => e.key))],
          now,
          (of) => {
            for (const e of events) {
              from(of(e.key));
              applyLog(of(e.key), e, now);
            }
          },
        );
        await addRequests(sdk, events, changed);
        await note(sdk, address.id, 'usage');
      } else if (path === 'hook') {
        const hook = readHook(body);
        if (!hook) return {};
        await changeSessions(sdk, [hook.key], now, (of) => {
          from(of(hook.key));
          applyHook(of(hook.key), hook, now);
        });
        await note(sdk, address.id, 'status');
      } else if (path === 'status') {
        const line = readStatus(body);
        if (!line) return 'Colony';
        await changeSessions(sdk, [line.key], now, (of) => {
          from(of(line.key));
          applyStatus(of(line.key), line);
        });
        const merged = mergeLimits(limits, line.limits, now);
        if (JSON.stringify(merged) !== JSON.stringify(limits)) {
          limits = merged;
          await sdk.kv.set('limits', limits as Json);
        }
        await note(sdk, address.id, 'limits');
        // What Claude Code shows below the prompt.
        const { five_hour, seven_day } = line.limits;
        return [
          line.modelName,
          line.context !== null && `context ${Math.round(line.context)}%`,
          five_hour && `5 hours ${Math.round(five_hour.used)}%`,
          seven_day && `week ${Math.round(seven_day.used)}%`,
        ]
          .filter(Boolean)
          .join(' · ');
      }
      return {};
    });
  },

  widgets: {
    async agents(options, { sdk }): Promise<AgentsData> {
      const now = Date.now();
      const names = options.names !== false;
      const doneFor = (typeof options.doneHours === 'number' ? options.doneHours : 8) * HOUR;
      const all = (await recentSessions(sdk, now - Math.max(doneFor, FAILED_FOR)))
        .filter((s) => s.used)
        .map((s) => ({ s, v: see(s, now) }))
        .filter(({ s, v }) =>
          v.state === 'done'
            ? now - v.since < doneFor
            : v.state === 'working' || now - s.since < FAILED_FOR,
        )
        .sort(
          (a, b) =>
            ORDER[a.v.state] - ORDER[b.v.state] ||
            // Who has waited longest first; of the finished ones, the latest.
            (a.v.state === 'done' ? b.v.since - a.v.since : a.v.since - b.v.since),
        )
        .slice(0, 50);
      const used = await costOfSessions(
        sdk,
        all.map(({ s }) => s.key),
      );
      return {
        connected: addresses.length > 0,
        names,
        agents: all.map(({ s, v }) => ({
          state: v.state,
          since: v.since,
          what: words(s, v),
          helpers: v.agents,
          cloud: s.cloud,
          model: s.model,
          project: names ? s.project : '',
          title: names ? s.title : '',
          machine: names ? s.machine : '',
          url: names && s.cloud ? cloudUrl(s.key) : null,
          context: s.context,
          tokens: used.get(s.key)?.fresh ?? 0,
        })),
      };
    },

    async usage(options, { sdk }): Promise<UsageData> {
      const days = [7, 14, 30].includes(options.days as number) ? (options.days as number) : 14;
      const zone = sdk.format.prefs?.timezone ?? 'UTC';
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now());
      const { perDay, projects, models } = await usageOf(sdk, days, zone, today);
      const byDay = new Map(perDay.map((d) => [d.day, d]));
      const none = { fresh: 0, cached: 0, cost: 0 };
      const total = { ...none };
      for (const d of perDay) {
        total.fresh += d.fresh;
        total.cached += d.cached;
        total.cost += d.cost;
      }
      return {
        connected: addresses.length > 0,
        show: options.show === 'cost' ? 'cost' : 'tokens',
        days: Array.from({ length: days }, (_, i) => {
          const day = new Date(Date.parse(today) - (days - 1 - i) * 24 * HOUR)
            .toISOString()
            .slice(0, 10);
          return { ...(byDay.get(day) ?? none), day };
        }),
        total,
        projects: options.names === false ? [] : projects,
        models,
      };
    },

    limits(): LimitsData {
      return {
        connected: addresses.length > 0,
        limits: (['five_hour', 'seven_day', 'spend_limit'] as const).flatMap((id) => {
          const l = limits[id];
          return l ? [{ id, ...l }] : [];
        }),
      };
    },
  },

  async attention({ sdk }): Promise<AttentionItem[]> {
    const now = Date.now();
    const out: AttentionItem[] = [];
    for (const s of await recentSessions(sdk, now - FAILED_FOR)) {
      if (s.state !== 'waiting' && s.state !== 'failed') continue;
      const url = s.cloud ? cloudUrl(s.key) : null;
      out.push({
        key: `${s.key}:${s.since}`,
        title: `Claude ${whereOf(s)}: ${words(s, see(s, now)).toLowerCase()}`,
        severity: 'warning',
        since: new Date(s.since).toISOString(),
        ...(url ? { href: url } : {}),
      });
    }
    for (const [id, name] of [
      ['five_hour', '5-hour'],
      ['seven_day', 'weekly'],
    ] as const) {
      const l = limits[id];
      if (!l || l.used < 90 || l.resetsAt <= now) continue;
      out.push({
        key: `limit:${id}:${Math.round(l.resetsAt / HOUR)}`,
        title: `Claude's ${name} limit is ${Math.round(Math.min(l.used, 100))}% used`,
        detail: `It resets ${sdk.format.dateTime(l.resetsAt)}.`,
        severity: 'warning',
      });
    }
    return out;
  },

  pages: {
    async setup({ sdk, params, actor }): Promise<SetupData | { token: string | null }> {
      if (params.token !== undefined) {
        // Not in the action's answer, which the actions log keeps.
        const t = actor?.role === 'admin' ? tokens.get(params.token) : undefined;
        return { token: t && t.until > Date.now() ? t.token : null };
      }
      addresses = await sdk.inbox.list();
      return {
        computers: await Promise.all(
          addresses.map(async (a) => ({ ...a, reports: await reportedKinds(sdk, a.id) })),
        ),
      };
    },
  },

  actions: {
    async connect(_target, { name }, { sdk }) {
      const { token, ...address } = await sdk.inbox.create(String(name).trim());
      const now = Date.now();
      for (const [id, t] of tokens) if (t.until <= now) tokens.delete(id);
      tokens.set(address.id, { token, until: now + TOKEN_FOR });
      addresses = await sdk.inbox.list();
      return { ok: true, data: { id: address.id } };
    },
    async disconnect(_target, { id }, { sdk }) {
      await sdk.inbox.remove(String(id));
      tokens.delete(String(id));
      await sdk.kv.delete(`kinds:${String(id)}`);
      addresses = await sdk.inbox.list();
      return { ok: true };
    },
  },
});
