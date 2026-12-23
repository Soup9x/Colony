import type { FakeHttpRequest, FakeHttpResponse } from '@colony/sdk/testing';

/**
 * A small Google Calendar for the tests: sign-in, calendars, and events with sync tokens, as
 * the API's reference describes them. It isn't part of the module's package.
 */

type Obj = Record<string, unknown>;
interface Cal {
  id: string;
  summary: string;
  made: boolean;
  color: string;
  events: Map<string, Obj & { n: number }>;
}

export class StandIn {
  readonly calendars = new Map<string, Cal>();
  readonly requests: { method: string; path: string; body: Obj | null }[] = [];
  scope = '';
  /** Google no longer takes the sign-in. */
  revoked = false;
  /** Answers to give instead, first in first out. */
  fail: FakeHttpResponse[] = [];
  /** Sync tokens older than this are gone (410). */
  oldest = 0;
  now: () => number = Date.now;
  #n = 0;
  #last = 0;

  constructor(readonly email = 'sam@example.com') {
    this.calendars.set(email, this.#cal(email, email, false, '#9a9cff'));
  }

  #cal(id: string, summary: string, made: boolean, color: string): Cal {
    return { id, summary, made, color, events: new Map() };
  }
  addCalendar(id: string, summary: string, color = '#16a765') {
    this.calendars.set(id, this.#cal(id, summary, false, color));
  }
  /** Colony's own calendar there. */
  get colony(): Cal {
    return [...this.calendars.values()].find((c) => c.made)!;
  }
  events(cal: Cal = this.colony): Obj[] {
    return [...cal.events.values()].filter((e) => e.status !== 'cancelled');
  }

  /** Someone changes an event in Google Calendar itself (`null` fields go). */
  put(cal: Cal, id: string, change: Obj): Obj {
    const had = cal.events.get(id);
    const next: Obj & { n: number } = { status: 'confirmed', ...had, id, n: ++this.#n };
    for (const [k, v] of Object.entries(change)) {
      if (v === null) delete next[k];
      else if (/^(start|end)$/.test(k) && had) {
        const t = { ...(had[k] as Obj), ...(v as Obj) };
        for (const f of Object.keys(t)) if (t[f] === null) delete t[f];
        next[k] = t;
      } else next[k] = v;
    }
    // Every change has a later time than the one before.
    this.#last = Math.max(this.now(), this.#last + 1);
    next.updated = new Date(this.#last).toISOString();
    next.htmlLink = `https://www.google.com/calendar/event?eid=${id}`;
    cal.events.set(id, next);
    return next;
  }

  handle = (req: FakeHttpRequest): FakeHttpResponse => {
    const json = (status: number, body: unknown): FakeHttpResponse => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: body === null ? '' : JSON.stringify(body),
    });
    const error = (code: number, reason: string) =>
      json(code, { error: { code, message: reason, errors: [{ reason }] } });
    const u = new URL(req.url);
    const method = req.method ?? 'GET';
    if (u.host === 'oauth2.googleapis.com') {
      const f = new URLSearchParams(req.body);
      if (u.pathname === '/revoke') return json(200, {});
      if (f.get('client_secret') !== 'secret') return json(401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'refresh_token') {
        if (this.revoked) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: 'access', expires_in: 3599 });
      }
      this.revoked = false;
      return json(200, {
        access_token: 'access',
        refresh_token: 'refresh',
        expires_in: 3599,
        scope: this.scope,
      });
    }
    const body = req.body ? (JSON.parse(req.body) as Obj) : null;
    const path = u.pathname.replace('/calendar/v3', '');
    this.requests.push({ method, path, body });
    if (req.headers?.authorization !== 'Bearer access') return error(401, 'authError');
    const planned = this.fail.shift();
    if (planned) return planned;
    if (path === '/users/me/calendarList')
      return json(200, {
        items: [...this.calendars.values()].map((c) => ({
          id: c.id,
          summary: c.summary,
          backgroundColor: c.color,
          ...(c.id === this.email ? { primary: true } : {}),
        })),
      });
    if (path === '/calendars' && method === 'POST') {
      const id = `c${this.calendars.size}@group.calendar.google.com`;
      this.calendars.set(id, this.#cal(id, String(body!.summary), true, '#f83a22'));
      return json(200, { id });
    }
    const m = /^\/calendars\/([^/]+)(?:\/events(?:\/([^/]+))?)?$/.exec(path);
    const cal = m && this.calendars.get(decodeURIComponent(m[1]!));
    if (!cal) return error(404, 'notFound');
    // The app may only change calendars it made.
    if (method !== 'GET' && !cal.made) return error(403, 'forbidden');
    if (!path.includes('/events')) return json(200, { id: cal.id });
    const id = m[2] && decodeURIComponent(m[2]);
    if (method === 'GET') return this.#list(cal, u.searchParams, json, error);
    if (method === 'POST') {
      const wanted = String(body!.id);
      if (!/^[0-9a-v]{5,1024}$/.test(wanted)) return error(400, 'invalid');
      if (cal.events.has(wanted)) return error(409, 'duplicate');
      return json(200, this.put(cal, wanted, body!));
    }
    const had = id ? cal.events.get(id) : undefined;
    if (!had) return error(404, 'notFound');
    if (method === 'DELETE') {
      if (had.status === 'cancelled') return error(410, 'deleted');
      this.put(cal, id!, { status: 'cancelled' });
      return json(204, null);
    }
    if (had.status === 'cancelled' && body!.status !== 'confirmed') return error(404, 'notFound');
    return json(200, this.put(cal, id!, body!));
  };

  #list(
    cal: Cal,
    q: URLSearchParams,
    json: (s: number, b: unknown) => FakeHttpResponse,
    error: (c: number, r: string) => FakeHttpResponse,
  ): FakeHttpResponse {
    if (q.has('timeMin')) {
      const [from, to] = [Date.parse(q.get('timeMin')!), Date.parse(q.get('timeMax')!)];
      const at = (t: Obj) => Date.parse(String(t.dateTime ?? t.date));
      return json(200, {
        items: this.events(cal).filter((e) => at(e.start as Obj) < to && at(e.end as Obj) > from),
      });
    }
    const token = Number(q.get('syncToken') ?? 0);
    if (q.has('syncToken') && token < this.oldest) return error(410, 'fullSyncRequired');
    const size = 3; // Small, so that every test also turns pages.
    const at = Number(q.get('pageToken') ?? 0);
    const all = [...cal.events.values()].filter((e) => e.n > token).sort((a, b) => a.n - b.n);
    const more = at + size < all.length;
    return json(200, {
      items: all.slice(at, at + size),
      ...(more ? { nextPageToken: String(at + size) } : { nextSyncToken: String(this.#n) }),
    });
  }
}
