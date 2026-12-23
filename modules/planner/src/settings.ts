import type { Settings } from './backend.ts';
import { button, modal } from './editor.ts';
import { LOOPBACK, redirectProblem } from './redirect.ts';
import { isTime } from './time.ts';
import { h, icon, type PlannerElement } from './ui.ts';

/** Reminders and Google Calendar, for the person looking; for admins also Google's app. */

/** Where Google sends people back to: this page, when Google accepts its address. */
const returnTo = () => {
  const here = `${window.location.origin}${window.location.pathname}`;
  return redirectProblem(here) ? LOOPBACK : here;
};

const link = (text: string, href: string) =>
  h('a', { text, attrs: { href, target: '_blank', rel: 'noopener noreferrer' } });
const para = (...c: (Node | string)[]) => h('p', null, ...c);
const step = (n: number, ...c: (Node | string | null)[]) =>
  h('div', { class: 'step', attrs: { 'data-n': String(n) } }, ...c);

export function openSettings(host: PlannerElement, root: ShadowRoot): void {
  const m = modal(root, 'Calendar settings', '600px');
  const err = h('div', { class: 'err', attrs: { role: 'alert' } });
  const ok = h('div', { class: 'xs soft', attrs: { role: 'status' } });
  const content = h('div', { class: 'block', text: 'Loading…' });
  m.body.append(content, err, ok);
  m.foot.append(h('span', { class: 'sp' }), button('Close', 'secondary', m.close));
  let changingApp = false;

  const run = async (action: string, params: Record<string, unknown>, said: string) => {
    err.textContent = ok.textContent = '';
    const problem = await host.quiet(action, params);
    if (problem) err.textContent = problem;
    else {
      ok.textContent = said;
      await load();
    }
    return !problem;
  };

  const connect = async () => {
    err.textContent = ok.textContent = '';
    const redirectUri = returnTo();
    try {
      const r = await host.ctx?.runUserAction?.('planner.connect', { redirectUri });
      const url = (r?.data as { url?: string } | undefined)?.url;
      if (!url) return;
      if (redirectUri === LOOPBACK) pasteBack(url);
      else window.location.assign(url);
    } catch (e) {
      err.textContent = (e as Error).message;
    }
  };

  /** Google can't return to this Colony: the person brings the address over. */
  const pasteBack = (url: string) => {
    const input = h('input', {
      label: 'Address after signing in',
      attrs: {
        type: 'text',
        maxlength: '3000',
        autocomplete: 'off',
        placeholder: `${LOOPBACK}/?state=…`,
      },
    });
    content.replaceChildren(
      h('h3', { text: 'Sign in to Google' }),
      step(1, para(link('Open Google’s sign-in', url), ' and allow what it asks.')),
      step(
        2,
        para(
          'You end up on a page that doesn’t load. That is expected: Google only returns to https addresses, and you opened Colony without. Copy that page’s whole address and paste it here.',
        ),
        input,
        h(
          'div',
          { class: 'line' },
          button('Finish', 'primary', () => {
            let q: URLSearchParams | null = null;
            try {
              q = new URL(input.value.trim()).searchParams;
            } catch {
              // Said below.
            }
            const code = q?.get('code');
            const state = q?.get('state');
            if (!code || !state) {
              err.textContent = `That isn't the whole address. It starts with ${LOOPBACK} and has "code=" in it.`;
              return;
            }
            void run('finish', { code, state }, 'Connected.');
          }),
          button('Back', 'ghost', () => void load()),
        ),
      ),
    );
    input.focus();
  };

  const appSteps = (s: Settings): Node => {
    const id = h('input', {
      label: 'Client ID',
      attrs: { type: 'text', autocomplete: 'off', maxlength: '300', spellcheck: 'false' },
    });
    id.value = s.clientId ?? '';
    const secret = h('input', {
      label: 'Client secret',
      attrs: { type: 'password', autocomplete: 'new-password', maxlength: '300' },
    });
    if (s.clientId) secret.placeholder = 'Unchanged';
    const back = returnTo();
    const copy = h('button', {
      class: 'mini',
      text: 'Copy',
      onclick: () =>
        void navigator.clipboard?.writeText(back).then(() => (copy.textContent = 'Copied')),
    });
    return h(
      'div',
      { class: 'block', style: { border: '0', padding: '0' } },
      para(
        'Google wants every Colony to have an app of its own. It is free and takes about five minutes, once; after that everyone here connects with one click.',
      ),
      step(
        1,
        para(
          'In ',
          link('Google Cloud', 'https://console.cloud.google.com/projectcreate'),
          ', make a project. Then turn on the ',
          link(
            'Google Calendar API',
            'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com',
          ),
          ' for it.',
        ),
      ),
      step(
        2,
        para(
          'In ',
          link('Google Auth Platform', 'https://console.cloud.google.com/auth/overview'),
          ', press Get started. Give the app a name (“Colony”), choose External, and fill in your own email address.',
        ),
      ),
      step(
        3,
        para(
          'Under ',
          link('Audience', 'https://console.cloud.google.com/auth/audience'),
          ', press Publish app. If you leave it in testing, Google signs everyone out after seven days.',
        ),
      ),
      step(
        4,
        para(
          'Under ',
          link('Clients', 'https://console.cloud.google.com/auth/clients'),
          ', create a client of the type “Web application” with this authorized redirect URI:',
        ),
        h(
          'div',
          { class: 'copy' },
          h('code', { text: back }),
          window.isSecureContext ? copy : null,
        ),
      ),
      step(
        5,
        para('Paste what Google shows then. Colony keeps the secret encrypted.'),
        h(
          'div',
          { class: 'line' },
          h('div', { class: 'f' }, h('span', { class: 'l', text: 'Client ID' }), id),
          h('div', { class: 'f' }, h('span', { class: 'l', text: 'Client secret' }), secret),
        ),
        h(
          'div',
          { class: 'line' },
          button('Save', 'primary', () => {
            changingApp = false;
            void run(
              'google-app',
              { clientId: id.value.trim(), clientSecret: secret.value.trim() },
              'Saved. Now connect your calendar.',
            );
          }),
          s.google.ready
            ? button('Cancel', 'ghost', () => ((changingApp = false), void load()))
            : null,
        ),
      ),
    );
  };

  const google = (s: Settings): (Node | null)[] => {
    const g = s.google;
    const head = h('h3', { text: 'Google Calendar' });
    if (changingApp) return [head, appSteps(s)];
    if (!g.ready)
      return s.clientId === undefined
        ? [head, para('An admin of this Colony has to set this up first, on this same page.')]
        : [head, appSteps(s)];
    const app =
      s.clientId === undefined
        ? null
        : h('button', {
            class: 'mini',
            text: 'Change the Google app',
            onclick: () => ((changingApp = true), void load()),
          });
    if (g.state !== 'on')
      return [
        head,
        g.state === 'expired'
          ? para(
              'Google no longer accepts your sign-in. Connect again and everything continues where it was.',
            )
          : para(
              'See your Google calendars here, and get what you add in Colony on your phone. Colony makes one calendar of its own, called “Colony”, and can’t change your other ones.',
            ),
        h('p', {
          class: 'soft xs',
          text: 'Google may warn that it hasn’t verified the app. It is your own: choose Advanced, then continue.',
        }),
        h(
          'div',
          { class: 'line' },
          button('Connect Google Calendar', 'primary', () => void connect()),
          app,
        ),
      ];
    const shown = new Set(g.shown);
    let popups = g.popups;
    const send = () => void run('calendars', { shown: [...shown], popups }, 'Saved.');
    return [
      head,
      para(
        `Connected${g.email ? ` as ${g.email}` : ''}.`,
        g.syncedAt ? ` Last synced ${host.format?.relative(g.syncedAt) ?? ''}.` : '',
      ),
      g.problem ? h('div', { class: 'err', text: g.problem }) : null,
      g.calendars.length ? h('p', { class: 'soft xs', text: 'Show these calendars too:' }) : null,
      ...g.calendars.map((c) => {
        const box = h('input', { attrs: { type: 'checkbox' } });
        box.checked = shown.has(c.id);
        box.addEventListener('change', () => {
          if (box.checked) shown.add(c.id);
          else shown.delete(c.id);
          send();
        });
        return h(
          'label',
          { class: 'sw' },
          box,
          h('span', { class: 'dot', style: { '--c': c.color } }),
          c.name + (c.primary ? ' (your main calendar)' : ''),
        );
      }),
      (() => {
        const box = h('input', { attrs: { type: 'checkbox' } });
        box.checked = popups;
        box.addEventListener('change', () => {
          popups = box.checked;
          send();
        });
        return h(
          'label',
          { class: 'sw' },
          box,
          h(
            'span',
            null,
            'Let Google remind me too',
            h('div', {
              class: 'soft xs',
              text: 'The Google Calendar app on your phone then rings for what you add here. Turn it off when Colony already reaches your phone.',
            }),
          ),
        );
      })(),
      h(
        'div',
        { class: 'line' },
        button(
          'Disconnect',
          'secondary',
          () =>
            void run(
              'disconnect',
              {},
              'Disconnected. The “Colony” calendar stays in your Google account; delete it there if you like.',
            ),
        ),
        app,
      ),
    ];
  };

  const load = async () => {
    try {
      const s = await host.ctx?.load?.<Settings>({ view: 'settings' });
      if (!s) return;
      const morning = h('input', { label: 'Morning', attrs: { type: 'time' } });
      morning.value = s.prefs.morning;
      morning.addEventListener('change', () => {
        if (isTime(morning.value)) void run('prefs', { morning: morning.value }, 'Saved.');
      });
      content.classList.remove('block');
      content.replaceChildren(
        h(
          'div',
          { class: 'block' },
          h('h3', { text: 'Reminders' }),
          h(
            'div',
            { class: 'line' },
            h(
              'div',
              { class: 'f' },
              h('span', { class: 'l', text: 'Remind me of things without a time at' }),
              morning,
            ),
          ),
          h(
            'p',
            { class: 'soft xs' },
            icon('bell', 13),
            s.clientId === undefined
              ? 'Reminders go to the notification channels that are yours. Ask an admin of this Colony to add one for you.'
              : 'Reminders go to the notification channels that are yours: ',
            s.clientId === undefined
              ? null
              : h('a', {
                  text: 'set one up under Notifications',
                  attrs: { href: '/admin/notifications' },
                }),
            s.clientId === undefined ? null : ' and choose yourself as the person it belongs to.',
          ),
        ),
        h('div', { class: 'block' }, ...google(s)),
      );
    } catch (e) {
      err.textContent = (e as Error).message;
    }
  };
  void load();
}
