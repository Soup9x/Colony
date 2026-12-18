import nodemailer from 'nodemailer';
import { z } from 'zod';

/**
 * Notification channel senders (ARCHITECTURE §5.11): a Discord webhook and SMTP email.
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

const Email = z.email().max(254);
const Host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/, 'Enter a host name or IP address.');

export const DiscordConfig = z.object({}).strict();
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

export const CHANNEL_SECRETS = { discord: ['url'], email: ['password'] } as const;
export type ChannelType = keyof typeof CHANNEL_SECRETS;

/** Check a channel's settings and secrets before saving or testing. */
export function validateChannel(
  type: ChannelType,
  config: unknown,
  secrets: Record<string, string>,
): void {
  if (type === 'discord') {
    DiscordConfig.parse(config);
    if (!secrets.url) throw new ChannelError('Enter the webhook URL.', false);
    checkDiscordUrl(secrets.url);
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

export async function sendDiscord(
  url: string,
  m: Message,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const target = checkDiscordUrl(url);
  const body = {
    username: 'Colony',
    // Never ping anyone, whatever a title or body contains.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: m.title.slice(0, 256),
        ...(m.body ? { description: m.body.slice(0, 4000) } : {}),
        color: m.recovery ? COLORS.recovery : COLORS[m.severity],
        timestamp: new Date().toISOString(),
      },
    ],
  };
  let res: Response;
  try {
    res = await fetchImpl(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ChannelError(`Couldn't reach Discord: ${(err as Error).message}`, true);
  }
  if (res.ok) return;
  const text = (await res.text().catch(() => '')).slice(0, 300);
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after'));
    throw new ChannelError(
      'Discord is rate limiting this webhook.',
      true,
      Number.isFinite(after) ? Math.ceil(after * 1000) : undefined,
    );
  }
  if (res.status === 401 || res.status === 404) {
    throw new ChannelError(
      "Discord doesn't know this webhook (deleted, or the URL is wrong).",
      false,
    );
  }
  throw new ChannelError(
    `Discord answered ${res.status}${text ? `: ${text}` : ''}.`,
    res.status >= 500,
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
      text: `${m.title}\n\n${m.body ?? ''}\n\n— Colony`.trim(),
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
