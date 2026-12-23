import { describe, expect, it } from 'vitest';
import {
  ChannelError,
  checkDiscordUrl,
  checkSlackUrl,
  checkTeamsUrl,
  sendDiscord,
  sendEmail,
  sendNtfy,
  sendSlack,
  sendTeams,
  validateChannel,
} from './channels.js';

const URL_OK = 'https://discord.com/api/webhooks/123456/AbC-dEf_9';

const SLACK = 'https://hooks.slack.com/services/T000/B000/abcDEF123';
const TEAMS =
  'https://default0a1b.2c.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/0f9e/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=s3cret';

/** A fetch that records JSON posts and gives `reply`. */
function recorder(reply = () => new Response('ok')) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
    [];
  const fake = (async (url: URL, init: RequestInit) => {
    calls.push({
      url: String(url),
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    return reply();
  }) as unknown as typeof fetch;
  return { calls, fake };
}

describe('notification channels', () => {
  it('accepts only Slack and Teams webhook URLs', () => {
    expect(() => checkSlackUrl(SLACK)).not.toThrow();
    for (const bad of [
      'https://hooks.slack.com/triggers/T000/1/abc',
      'https://hooks.slack.com.evil.net/services/T000/B000/x',
      'http://hooks.slack.com/services/T000/B000/x',
      'https://slack.com/services/T000/B000/x',
    ])
      expect(() => checkSlackUrl(bad), bad).toThrow(ChannelError);
    expect(() => checkTeamsUrl(TEAMS)).not.toThrow();
    for (const bad of [
      TEAMS.replace('&sig=s3cret', ''),
      TEAMS.replace('.powerplatform.com', '.powerplatform.com.evil.net'),
      TEAMS.replace(':443', ':8443'),
      TEAMS.replace('/triggers/manual/paths/invoke', ''),
      'https://192.168.1.10/workflows/a/triggers/manual/paths/invoke?sig=x',
    ])
      expect(() => checkTeamsUrl(bad), bad).toThrow(ChannelError);
    expect(() => checkTeamsUrl('https://contoso.webhook.office.com/webhookb2/a')).toThrow(
      /switched off/,
    );
  });

  it('checks ntfy settings', () => {
    const ok = { server: 'https://ntfy.sh', topic: 'colony-1' };
    expect(() => validateChannel('ntfy', ok, { token: 'tk_1' })).not.toThrow();
    expect(() =>
      validateChannel('ntfy', { ...ok, server: 'http://10.0.0.5:8080' }, {}),
    ).not.toThrow();
    expect(() =>
      validateChannel('ntfy', { ...ok, server: 'http://10.0.0.5' }, { token: 'tk_1' }),
    ).toThrow(/clear text/);
    for (const bad of [
      { ...ok, topic: 'a/b' },
      { ...ok, topic: '' },
      { ...ok, server: 'https://ntfy.sh/topic' },
      { ...ok, server: 'https://me:pw@ntfy.sh' },
      { ...ok, server: 'file:///etc/passwd' },
      { ...ok, server: 'ntfy.sh' },
    ])
      expect(() => validateChannel('ntfy', bad, {}), JSON.stringify(bad)).toThrow();
  });

  it('posts a card to Teams', async () => {
    const { calls, fake } = recorder(() => new Response(null, { status: 202 }));
    await sendTeams(
      TEAMS,
      { title: 'NAS is down', body: 'one\ntwo', severity: 'critical', link: 'https://c.lan/x' },
      fake,
    );
    expect(calls[0]!.body).toMatchObject({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            type: 'AdaptiveCard',
            body: [
              { style: 'attention', items: [{ text: 'NAS is down' }] },
              { text: 'one\n\ntwo', wrap: true },
            ],
            actions: [{ type: 'Action.OpenUrl', url: 'https://c.lan/x' }],
          },
        },
      ],
    });
  });

  it("posts to Slack without pings, and explains Slack's refusals", async () => {
    const { calls, fake } = recorder();
    await sendSlack(
      SLACK,
      {
        title: '<!channel> a & b',
        body: '<@U1>' + '&'.repeat(3000),
        severity: 'warning',
        link: 'https://c.lan/?a=1&b=2',
      },
      fake,
    );
    const { text, attachments } = calls[0]!.body as {
      text: string;
      attachments: { color: string; blocks: { text: { text: string } }[] }[];
    };
    expect(text).toBe('&lt;!channel&gt; a &amp; b');
    expect(attachments[0]!.color).toBe('#f59e0b');
    const [body, link] = attachments[0]!.blocks.map((b) => b.text.text);
    expect(body).toMatch(/^&lt;@U1&gt;(&amp;)+$/);
    expect(body!.length).toBeLessThanOrEqual(3000);
    expect(link).toBe('<https://c.lan/?a=1&amp;b=2|Open in Colony>');

    const gone = recorder(() => new Response('no_service', { status: 404 }));
    await expect(
      sendSlack(SLACK, { title: 't', severity: 'info' }, gone.fake),
    ).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('no_service') });
  });

  it('publishes to ntfy with a priority, a link and the token', async () => {
    const { calls, fake } = recorder();
    const c = { server: 'https://ntfy.sh', topic: 'colony-1' };
    await sendNtfy(
      c,
      'tk_1',
      {
        title: 'Très bien ✓',
        body: '€'.repeat(2000),
        severity: 'critical',
        link: 'https://c.lan/',
      },
      fake,
    );
    expect(calls[0]).toMatchObject({
      url: 'https://ntfy.sh/',
      headers: { authorization: 'Bearer tk_1' },
      body: {
        topic: 'colony-1',
        title: 'Très bien ✓',
        priority: 5,
        tags: ['rotating_light'],
        click: 'https://c.lan/',
      },
    });
    const message = String(calls[0]!.body.message);
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(4000);
    expect(message).toMatch(/^€+…$/);

    const refused = recorder(() =>
      Response.json({ code: 40301, error: 'forbidden' }, { status: 403 }),
    );
    await expect(
      sendNtfy(c, undefined, { title: 't', severity: 'info' }, refused.fake),
    ).rejects.toMatchObject({
      retryable: false,
      message: expect.stringMatching(/said: forbidden$/),
    });

    await sendNtfy(c, undefined, { title: 'Milk', severity: 'info' }, fake);
    expect(calls[1]!.headers).not.toHaveProperty('authorization');
    expect(calls[1]!.body).toEqual({ topic: 'colony-1', message: 'Milk', priority: 3 });
  });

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
