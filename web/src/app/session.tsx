import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, post, type Me, type SessionTimeout } from './api.js';
import { useMe } from './auth.js';

/**
 * Session timeouts, seen from the page. The server ends a session nobody uses; pages refresh
 * themselves, so only the page knows whether someone is there. It says so with
 * `POST /auth/active`, at most once a minute, warns shortly before the end, and goes to the
 * sign-in page when it's over. Public kiosk pages don't use this: they have no session.
 */
export const PING_EVERY_MS = 60_000;
export const WARN_MS = 60_000;
/** When any tab of this browser last told the server, so an unused tab doesn't warn. */
const SHARED_KEY = 'colony-active-at';
const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/** For the sign-in page: say why the person is there. */
export const sessionNote = { ended: false };

/** When the session ends (ms), from the last answer and other tabs' activity since. */
export function endsAt(
  timeout: SessionTimeout,
  answeredAt: number,
  sharedActiveAt: number,
): { at: number; final: boolean } {
  const idle = Math.max(
    answeredAt + timeout.endsInSec * 1000,
    sharedActiveAt + timeout.idleSec * 1000,
  );
  const max = timeout.maxEndsInSec === null ? Infinity : answeredAt + timeout.maxEndsInSec * 1000;
  return { at: Math.min(idle, max), final: max <= idle };
}

const shared = () => {
  try {
    return Number(localStorage.getItem(SHARED_KEY)) || 0;
  } catch {
    return 0;
  }
};

/** The session was there and is gone: forget what it had loaded, and say so when signing in. */
export function useSessionEnd(me: Me | null | undefined) {
  const qc = useQueryClient();
  const had = useRef(false);
  useEffect(() => {
    if (me) had.current = true;
    else if (me === null && had.current) {
      had.current = false;
      sessionNote.ended = true;
      const keep = new Set(['me', 'setup-status', 'appearance']);
      qc.removeQueries({ predicate: (q) => !keep.has(String(q.queryKey[0])) });
    }
  }, [me, qc]);
}

export function SessionWatch() {
  const me = useMe();
  const timeout = me.data && me.data.state !== 'mfa_required' ? me.data.timeout : undefined;
  return timeout ? <Watch timeout={timeout} answeredAt={me.dataUpdatedAt} /> : null;
}

function Watch({ timeout, answeredAt }: { timeout: SessionTimeout; answeredAt: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [left, setLeft] = useState<{ sec: number; final: boolean } | null>(null);
  const now = useRef({ timeout, answeredAt });
  useEffect(() => {
    now.current = { timeout, answeredAt };
  }, [timeout, answeredAt]);
  const ping = useRef<() => void>(() => {});

  useEffect(() => {
    let lastPing = 0;
    let trailing: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const check = () => void qc.invalidateQueries({ queryKey: ['me'] });
    const send = async () => {
      clearTimeout(trailing);
      trailing = undefined;
      lastPing = Date.now();
      try {
        const r = await post<{ timeout: SessionTimeout }>('/auth/active');
        try {
          localStorage.setItem(SHARED_KEY, String(Date.now()));
        } catch {
          /* private mode: each tab counts for itself */
        }
        if (stopped) return;
        qc.setQueryData<Me | null>(['me'], (m) => (m ? { ...m, timeout: r.timeout } : m));
        setLeft(null);
      } catch (err) {
        if (!stopped && err instanceof ApiError && err.status < 500) check();
      }
    };
    ping.current = () => void send();

    // The first use is told at once, later ones once the minute is over.
    const onInput = (e: Event) => {
      if (!e.isTrusted || trailing) return;
      const wait = lastPing + PING_EVERY_MS - Date.now();
      if (wait <= 0) void send();
      else trailing = setTimeout(() => void send(), wait);
    };
    for (const type of INPUT) window.addEventListener(type, onInput, { passive: true });

    const tick = setInterval(() => {
      const end = endsAt(now.current.timeout, now.current.answeredAt, shared());
      const ms = end.at - Date.now();
      if (ms <= 0) check();
      setLeft((was) => {
        if (ms > WARN_MS) return null;
        const sec = Math.max(0, Math.ceil(ms / 1000));
        return was?.sec === sec && was.final === end.final ? was : { sec, final: end.final };
      });
    }, 1000);

    return () => {
      stopped = true;
      clearTimeout(trailing);
      clearInterval(tick);
      for (const type of INPUT) window.removeEventListener(type, onInput);
    };
  }, [qc]);

  if (!left) return null;
  return (
    <div className="session-banner" role="alert">
      <colony-icon name="clock" size={16}></colony-icon>
      <span>{t(left.final ? 'session.endsFinal' : 'session.ends', { count: left.sec })}</span>
      {left.final ? null : (
        <colony-button size="sm" variant="primary" onClick={() => ping.current()}>
          {t('session.stay')}
        </colony-button>
      )}
    </div>
  );
}
