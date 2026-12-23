import nodemailer from 'nodemailer';
import { z } from 'zod';

/**
 * Notification channel senders (ARCHITECTURE §5.11): Discord, Microsoft Teams and Slack
 * webhooks, ntfy (push to a phone) and SMTP email.
 * TLS is always verified; there is no option to turn that off.
 */

export type Severity = 'info' | 'warning' | 'critical';
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export interface Message {
  title: string;
  body?: string;
  severity: Severity;
  /** A resolved alert: shown in green whatever its severity. */
  recovery?: boolean;
  /** Full address to open from the notification. */
  link?: string;
}

export class ChannelError extends Error {
  constructor(
    message: string,
    /** Worth trying again later (network trouble, rate limited, 5xx). */
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

// ---- config ----------------------------------------------------------------------------------

const DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
]);

/** A Discord webhook URL, as Discord shows it under Integrations → Webhooks. */
export function checkDiscordUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ChannelError("That isn't a valid URL.", false);
  }
  if (
    url.protocol !== 'https:' ||
    !DISCORD_HOSTS.has(url.hostname) ||
    url.port !== '' ||
    url.username ||
    url.password ||
    !/^\/api(\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(url.pathname)
  ) {
    throw new ChannelError(
      'Use the webhook URL Discord shows (https://discord.com/api/webhooks/…).',
      false,
    );
  }
  return url;
}

/** Parse a secret webhook URL: https, no login in it, and the default port. */
function webhookUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ChannelError("That isn't a valid URL.", false);
  }
  return url.protocol !== 'https:' || url.port !== '' || url.username || url.password ? null : url;
}

/** The "incoming webhook" URL of a Slack app (one channel each). */
export function checkSlackUrl(raw: string): URL {
  const url = webhookUrl(raw);
  if (
    !url ||
    !['hooks.slack.com', 'hooks.slack-gov.com'].includes(url.hostname) ||
    !/^\/services\/\w+\/\w+\/\w+\/?$/.test(url.pathname)
  ) {
    throw new ChannelError(
      'Use the incoming webhook URL Slack shows (https://hooks.slack.com/services/…).',
      false,
    );
  }
  return url;
}

/**
 * The URL of a Teams "Send webhook alerts to a channel/chat" workflow. Those run on Power
 * Platform; Logic Apps an organization runs itself are on logic.azure.com and take the same card.
 */
export function checkTeamsUrl(raw: string): URL {
  const url = webhookUrl(raw);
  if (url && /(^|\.)(webhook\.office\.com|outlook\.office(365)?\.com)$/.test(url.hostname)) {
    throw new ChannelError(
      'This is an old Office 365 connector URL, which Microsoft switched off in 2026. In Teams, open Workflows, use "Send webhook alerts to a channel" (or "to a chat") and copy its URL.',
      false,
    );
  }
  if (
    !url ||
    !/\.(api\.powerplatform\.com|logic\.azure\.com)$/.test(url.hostname) ||
    !/\/workflows\/[^/]+\/triggers\/[^/]+\/paths\/invoke\/?$/.test(url.pathname) ||
    !url.searchParams.get('sig')
  ) {
    throw new ChannelError(
      'Use the whole webhook URL from the Teams workflow (https://….api.powerplatform.com/…&sig=…).',
      false,
    );
  }
  return url;
}

const Email = z.email().max(254);
const Host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/, 'Enter a host name or IP address.');

/** Discord, Teams and Slack: everything is in the webhook URL, which is a secret. */
export const WebhookConfig = z.object({}).strict();
export const NtfyConfig = z
  .object({
    /** The ntfy server's root address: ntfy.sh or one's own. */
    server: z
      .string()
      .trim()
      .max(300)
      .refine((raw) => {
        if (!URL.canParse(raw)) return false;
        const u = new URL(raw);
        return (
          (u.protocol === 'https:' || u.protocol === 'http:') &&
          u.pathname === '/' &&
          !u.search &&
          !u.hash &&
          !u.username &&
          !u.password
        );
      }, 'Enter the server address only, like https://ntfy.sh.'),
    topic: z
      .string()
      .trim()
      .regex(/^[-_A-Za-z0-9]{1,64}$/, 'Use up to 64 letters, digits, dashes and underscores.'),
  })
  .strict();
export type NtfyConfig = z.infer<typeof NtfyConfig>;
export const EmailConfig = z
  .object({
    host: Host,
    port: z.number().int().min(1).max(65535),
    /** tls: TLS from the start (465); starttls: required upgrade (587); none: no TLS, no login. */
    security: z.enum(['tls', 'starttls', 'none']),
    username: z.string().max(254).optional(),
    from: Email,
    to: z.array(Email).min(1).max(20),
  })
  .strict();
export type EmailConfig = z.infer<typeof EmailConfig>;

export const CHANNEL_TYPES = ['discord', 'teams', 'slack', 'ntfy', 'email'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];
export const CHANNEL_SECRETS: Record<ChannelType, readonly string[]> = {
  discord: ['url'],
  teams: ['url'],
  slack: ['url'],
  ntfy: ['token'],
  email: ['password'],
};
const URL_CHECKS = { discord: checkDiscordUrl, teams: checkTeamsUrl, slack: checkSlackUrl };

/** Check a channel's settings and secrets before saving or testing. */
export function validateChannel(
  type: ChannelType,
  config: unknown,
  secrets: Record<string, string>,
): void {
  if (type === 'discord' || type === 'teams' || type === 'slack') {
    WebhookConfig.parse(config);
    if (!secrets.url) throw new ChannelError('Enter the webhook URL.', false);
    URL_CHECKS[type](secrets.url);
    return;
  }
  if (type === 'ntfy') {
    const { server } = NtfyConfig.parse(config);
    if (secrets.token && new URL(server).protocol !== 'https:') {
      throw new ChannelError(
        'An access token needs an https:// server: over http:// it would cross the network in clear text.',
        false,
      );
    }
    return;
  }
  const c = EmailConfig.parse(config);
  if (c.security === 'none' && (c.username || secrets.password)) {
    throw new ChannelError(
      'A login needs TLS or STARTTLS: without them the password would cross the network in clear text.',
      false,
    );
  }
  if (c.username && !secrets.password) throw new ChannelError('Enter the password.', false);
}

// ---- sending ---------------------------------------------------------------------------------

const COLORS = { info: 0x3b82f6, warning: 0xf59e0b, critical: 0xef4444, recovery: 0x22c55e };
const TIMEOUT_MS = 15_000;

/** The service's own words: the message in a JSON answer (ntfy, Teams), or the text itself. */
function reason(answer: string): string {
  let text = answer;
  try {
    const { error } = JSON.parse(answer) as { error?: string | { message?: string } };
    text = (typeof error === 'string' ? error : error?.message) ?? answer;
  } catch {
    // Not JSON.
  }
  return String(text).trim().slice(0, 300);
}

/**
 * POST a JSON body. `gone` is what a refusal (401, 403, 404, 410) means for this service:
 * trying again won't help then. The target may hold a secret, so errors never name it.
 */
async function postJson(
  service: string,
  target: URL,
  body: object,
  gone: string,
  fetchImpl: typeof fetch,
  headers: Record<string, string> = {},
): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const e = err as Error & { cause?: { message?: string } };
    throw new ChannelError(`Couldn't reach ${service}: ${e.cause?.message || e.message}`, true);
  }
  if (res.ok) {
    await res.body?.cancel().catch(() => {});
    return;
  }
  const text = reason(await res.text().catch(() => ''));
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after') ?? NaN);
    throw new ChannelError(
      `${service} is rate limiting Colony${text ? `: ${text}` : ''}.`,
      true,
      Number.isFinite(after) ? Math.ceil(after * 1000) : undefined,
    );
  }
  if ([401, 403, 404, 410].includes(res.status)) {
    throw new ChannelError(`${gone}${text ? ` ${service} said: ${text}` : ''}`, false);
  }
  throw new ChannelError(
    `${service} answered ${res.status}${text ? `: ${text}` : ''}.`,
    res.status >= 500,
  );
}

export function sendDiscord(url: string, m: Message, fetchImpl: typeof fetch = fetch) {
  const body = {
    username: 'Colony',
    // Never ping anyone, whatever a title or body contains.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: m.title.slice(0, 256),
        ...(m.body ? { description: m.body.slice(0, 4000) } : {}),
        ...(m.link ? { url: m.link } : {}),
        color: m.recovery ? COLORS.recovery : COLORS[m.severity],
        timestamp: new Date().toISOString(),
      },
    ],
  };
  return postJson(
    'Discord',
    checkDiscordUrl(url),
    body,
    "Discord doesn't know this webhook (deleted, or the URL is wrong).",
    fetchImpl,
  );
}

const CARD_STYLES = {
  info: 'accent',
  warning: 'warning',
  critical: 'attention',
  recovery: 'good',
} as const;

/** An Adaptive Card, which is what a Teams webhook workflow posts. */
export function sendTeams(url: string, m: Message, fetchImpl: typeof fetch = fetch) {
  const card = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    fallbackText: m.title,
    msteams: { width: 'Full' },
    body: [
      {
        type: 'Container',
        style: CARD_STYLES[m.recovery ? 'recovery' : m.severity],
        bleed: true,
        items: [{ type: 'TextBlock', text: m.title, weight: 'Bolder', size: 'Medium', wrap: true }],
      },
      // A single line break is dropped in a TextBlock; two start a new line.
      ...(m.body
        ? [{ type: 'TextBlock', text: m.body.replace(/\r?\n/g, '\n\n'), wrap: true }]
        : []),
    ],
    ...(m.link
      ? { actions: [{ type: 'Action.OpenUrl', title: 'Open in Colony', url: m.link }] }
      : {}),
  };
  return postJson(
    'Teams',
    checkTeamsUrl(url),
    {
      type: 'message',
      attachments: [
        { contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card },
      ],
    },
    "Teams doesn't accept this webhook (the workflow was deleted or turned off, only lets signed-in people post, or the URL is wrong).",
    fetchImpl,
  );
}

/** Slack's own escaping: without it `<!channel>` in a title would ping everyone. */
const slackText = (s: string, max: number) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, max)
    .replace(/&[a-z]*$/, '');

export function sendSlack(url: string, m: Message, fetchImpl: typeof fetch = fetch) {
  const section = (text: string) => ({
    type: 'section',
    text: { type: 'mrkdwn', text, verbatim: true },
  });
  const blocks = [
    ...(m.body ? [section(slackText(m.body, 3000))] : []),
    ...(m.link
      ? [section(`<${m.link.replace(/&/g, '&amp;').replace(/\|/g, '%7C')}|Open in Colony>`)]
      : []),
  ];
  const color = m.recovery ? COLORS.recovery : COLORS[m.severity];
  return postJson(
    'Slack',
    checkSlackUrl(url),
    {
      // The title is the message itself, so it is also what a phone's notification shows.
      text: slackText(m.title, 1000),
      ...(blocks.length
        ? { attachments: [{ color: `#${color.toString(16).padStart(6, '0')}`, blocks }] }
        : {}),
    },
    "Slack doesn't accept this webhook (removed, its channel is archived, or the URL is wrong).",
    fetchImpl,
  );
}

const NTFY_PRIORITY = { info: 3, warning: 4, critical: 5 } as const;

/** ntfy turns a longer message into an attached file. */
function cutBytes(s: string, max: number): string {
  const b = Buffer.from(s);
  if (b.length <= max) return s;
  return `${b
    .subarray(0, max - 3)
    .toString()
    .replace(/\uFFFD+$/, '')}…`;
}

/** Published as JSON to the server's root: headers can't carry every character. */
export async function sendNtfy(
  config: NtfyConfig,
  token: string | undefined,
  m: Message,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  validateChannel('ntfy', config, token ? { token } : {});
  const c = NtfyConfig.parse(config);
  const tag = m.recovery
    ? 'white_check_mark'
    : { info: null, warning: 'warning', critical: 'rotating_light' }[m.severity];
  await postJson(
    'ntfy',
    new URL(c.server),
    {
      topic: c.topic,
      ...(m.body ? { title: m.title, message: cutBytes(m.body, 4000) } : { message: m.title }),
      priority: m.recovery ? 3 : NTFY_PRIORITY[m.severity],
      ...(tag ? { tags: [tag] } : {}),
      ...(m.link ? { click: m.link } : {}),
    },
    'ntfy refused it: check the server address, the access token and that it may write to this topic.',
    fetchImpl,
    token ? { authorization: `Bearer ${token}` } : {},
  );
}

type Transport = Pick<ReturnType<typeof nodemailer.createTransport>, 'sendMail' | 'close'>;

export async function sendEmail(
  config: EmailConfig,
  password: string | undefined,
  m: Message,
  createTransport: (o: object) => Transport = (o) => nodemailer.createTransport(o),
): Promise<void> {
  const c = EmailConfig.parse(config);
  const transport = createTransport({
    host: c.host,
    port: c.port,
    secure: c.security === 'tls',
    requireTLS: c.security === 'starttls',
    ignoreTLS: c.security === 'none',
    ...(c.username ? { auth: { user: c.username, pass: password ?? '' } } : {}),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: 30_000,
    dnsTimeout: TIMEOUT_MS,
  });
  const tag = m.recovery ? 'Resolved' : m.severity === 'info' ? null : m.severity.toUpperCase();
  try {
    await transport.sendMail({
      from: c.from,
      to: c.to,
      subject: `${tag ? `[${tag}] ` : ''}${m.title}`.replace(/[\r\n]+/g, ' ').slice(0, 250),
      text: [m.title, m.body, m.link, '— Colony'].filter(Boolean).join('\n\n'),
    });
  } catch (err) {
    const e = err as Error & { responseCode?: number; code?: string };
    const permanent =
      (e.responseCode !== undefined && e.responseCode >= 500) ||
      e.code === 'EAUTH' ||
      e.code === 'EENVELOPE';
    throw new ChannelError(`The mail server refused it: ${e.message}`.slice(0, 500), !permanent);
  } finally {
    transport.close();
  }
}
