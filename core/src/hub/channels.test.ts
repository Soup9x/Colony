import { describe, expect, it } from 'vitest';
import {
  ChannelError,
  checkDiscordUrl,
  sendDiscord,
  sendEmail,
  validateChannel,
} from './channels.js';

const URL_OK = 'https://discord.com/api/webhooks/123456/AbC-dEf_9';

describe('notification channels', () => {
  it('accepts only Discord webhook URLs', () => {
    expect(checkDiscordUrl(URL_OK).hostname).toBe('discord.com');
    expect(() => checkDiscordUrl('https://discordapp.com/api/v10/webhooks/1/x')).not.toThrow();
    for (const bad of [
      'http://discord.com/api/webhooks/1/x',
      'https://discord.com.evil.net/api/webhooks/1/x',
      'https://discord.com:8443/api/webhooks/1/x',
      'https://user:pw@discord.com/api/webhooks/1/x',
      'https://discord.com/api/users/1',
      'https://192.168.1.10/api/webhooks/1/x',
      'not a url',
    ]) {
      expect(() => checkDiscordUrl(bad), bad).toThrow(ChannelError);
    }
  });

  it('checks email settings', () => {
    const base = {
      host: 'smtp.example.com',
      port: 587,
      from: 'c@example.com',
      to: ['me@example.com'],
    };
    expect(() => validateChannel('email', { ...base, security: 'starttls' }, {})).not.toThrow();
    expect(() =>
      validateChannel('email', { ...base, security: 'tls', username: 'me' }, {}),
    ).toThrow(/password/);
    expect(() =>
      validateChannel('email', { ...base, security: 'none', username: 'me' }, { password: 'x' }),
    ).toThrow(/clear text/);
    expect(() => validateChannel('email', { ...base, security: 'tls', host: 'a b' }, {})).toThrow();
    expect(() => validateChannel('email', { ...base, security: 'tls', to: [] }, {})).toThrow();
    expect(() =>
      validateChannel('email', { ...base, security: 'tls', rejectUnauthorized: false }, {}),
    ).toThrow();
  });

  it('posts to Discord without pings and classifies failures', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let reply = new Response(null, { status: 204 });
    const fake = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return reply;
    }) as unknown as typeof fetch;
    await sendDiscord(URL_OK, { title: '@everyone disk full', severity: 'critical' }, fake);
    expect(calls[0]!.url).toBe(URL_OK);
    expect(calls[0]!.body).toMatchObject({
      allowed_mentions: { parse: [] },
      embeds: [{ title: '@everyone disk full', color: 0xef4444 }],
    });

    reply = new Response('slow down', { status: 429, headers: { 'retry-after': '2.5' } });
    await expect(sendDiscord(URL_OK, { title: 't', severity: 'info' }, fake)).rejects.toMatchObject(
      {
        retryable: true,
        retryAfterMs: 2500,
      },
    );
    reply = new Response('', { status: 404 });
    await expect(sendDiscord(URL_OK, { title: 't', severity: 'info' }, fake)).rejects.toMatchObject(
      {
        retryable: false,
      },
    );
    reply = new Response('', { status: 502 });
    await expect(sendDiscord(URL_OK, { title: 't', severity: 'info' }, fake)).rejects.toMatchObject(
      {
        retryable: true,
      },
    );
  });

  it('sends email with verified TLS and a one-line subject', async () => {
    const seen: { opts?: Record<string, unknown>; mail?: Record<string, unknown> } = {};
    const transport = (opts: object) => {
      seen.opts = opts as Record<string, unknown>;
      return {
        sendMail: async (mail: Record<string, unknown>) => {
          seen.mail = mail;
          return {};
        },
        close: () => {},
      } as never;
    };
    await sendEmail(
      {
        host: 'smtp.example.com',
        port: 465,
        security: 'tls',
        username: 'me',
        from: 'c@example.com',
        to: ['a@example.com'],
      },
      'pw',
      { title: 'Disk\r\nBcc: x@evil.com', severity: 'warning' },
      transport,
    );
    expect(seen.opts).toMatchObject({
      secure: true,
      requireTLS: false,
      auth: { user: 'me', pass: 'pw' },
    });
    expect(seen.opts).not.toHaveProperty('tls');
    expect(seen.mail?.subject).toBe('[WARNING] Disk Bcc: x@evil.com');

    const failing = () =>
      ({
        sendMail: async () => {
          throw Object.assign(new Error('Invalid login'), { code: 'EAUTH' });
        },
        close: () => {},
      }) as never;
    await expect(
      sendEmail(
        {
          host: 'smtp.example.com',
          port: 587,
          security: 'starttls',
          from: 'c@example.com',
          to: ['a@example.com'],
        },
        undefined,
        { title: 't', severity: 'info' },
        failing,
      ),
    ).rejects.toMatchObject({ retryable: false });
  });
});
