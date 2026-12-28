import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { get, type SearchItem, type Settings } from '../api.js';
import { useMe } from '../auth.js';
import { runAction } from '../board/modules.js';
import { ErrorNote } from '../components/ErrorNote.js';
import {
  SchemaForm,
  validateForm,
  withDefaults,
  type FormErrors,
} from '../components/SchemaForm.js';
import { IconImg } from '../icons/IconPicker.js';
import { bangUrl, matches, PAGES, parseBang } from './palette.js';

interface Row {
  id: string;
  group: string;
  title: string;
  subtitle?: string | undefined;
  icon?: string | undefined;
  /** A design-system icon name, when `icon` isn't an icon reference. */
  glyph?: string | undefined;
  run: () => void;
}

/** Open from anywhere: Ctrl/Cmd+K, or the search button in the top bar. */
export function useCommandPalette(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return [open, setOpen];
}

/**
 * Ctrl/Cmd+K: pages, boards, actions, integrations and module results, plus `!bang` web
 * shortcuts. Actions ask for their parameters here and confirm through the usual dialog;
 * they run through the same action service as everywhere else (`via: search`).
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(0);
  const [step, setStep] = useState<SearchItem | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [running, setRunning] = useState(false);
  // A modal can't open over this one, so confirmation happens here.
  const [asking, setAsking] = useState<{ message: string; answer: (ok: boolean) => void } | null>(
    null,
  );
  const confirmHere = (message: string) =>
    new Promise<boolean>((resolve) =>
      setAsking({
        message,
        answer: (ok) => {
          setAsking(null);
          resolve(ok);
        },
      }),
    );

  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(h);
  }, [q]);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const bang = parseBang(q, settings.data?.bangs ?? []);
  const server = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => get<{ items: SearchItem[] }>(`/search?q=${encodeURIComponent(debounced)}`),
    enabled: debounced.length > 0 && !debounced.startsWith('!'),
    staleTime: 10_000,
  });

  const go = (href: string) => {
    onClose();
    if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
    else void navigate(href);
  };

  const run = async (item: SearchItem, params: Record<string, unknown>) => {
    setRunning(true);
    setResult(null);
    try {
      const r = await runAction(item.actionId!, item.target ?? null, params, 'search', confirmHere);
      if (r.status !== 'cancelled') {
        setResult({ ok: true, message: r.message ?? t('search.done', { name: item.title }) });
      }
      setStep(null);
    } catch (err) {
      setResult({ ok: false, message: (err as Error).message });
    } finally {
      setRunning(false);
      input.current?.focus();
    }
  };

  const choose = (item: SearchItem) => {
    if (item.actionId) {
      // Module results carry their params; core actions with a schema ask for them first.
      const needs = !item.params && item.paramsSchema?.properties;
      if (needs && Object.keys(item.paramsSchema!.properties!).length) setStep(item);
      else void run(item, item.params ?? {});
    } else if (item.href) go(item.href);
  };

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    if (bang) {
      out.push({
        id: `bang:${bang.bang.key}`,
        group: t('search.groups.web'),
        title: bang.words
          ? t('search.bangFor', { name: bang.bang.name, words: bang.words })
          : t('search.bangOpen', { name: bang.bang.name }),
        glyph: 'search',
        run: () => go(bang.words ? bangUrl(bang.bang, bang.words) : new URL(bang.bang.url).origin),
      });
      return out;
    }
    const query = q.trim();
    if (query) {
      for (const p of PAGES) {
        if (p.admin && !isAdmin) continue;
        if (!matches(query, t(p.title))) continue;
        out.push({
          id: `page:${p.id}`,
          group: t('search.groups.pages'),
          title: t(p.title),
          glyph: p.icon,
          run: () => go(p.href),
        });
      }
    }
    for (const [i, it] of (server.data?.items ?? []).entries()) {
      if (!it.href && !it.actionId) continue;
      out.push({
        id: `${it.kind}:${i}:${it.title}`,
        group: t(`search.groups.${it.kind}`),
        title: it.title,
        subtitle: it.subtitle,
        icon: it.icon,
        glyph:
          it.kind === 'action'
            ? 'activity'
            : it.kind === 'board'
              ? 'layout'
              : it.kind === 'playlist'
                ? 'play'
                : it.kind === 'integration'
                  ? 'link'
                  : it.kind === 'device'
                    ? 'server'
                    : 'box',
        run: () => choose(it),
      });
    }
    return out;
    // go/choose only close over stable setters and navigate.
  }, [bang?.bang.key, bang?.words, q, isAdmin, server.data, t]);

  useEffect(() => setActive(0), [rows.length, q]);

  if (asking) {
    return (
      <colony-modal
        key="confirm"
        open
        heading={t('live.confirmTitle')}
        oncolony-close={() => asking.answer(false)}
      >
        <div className="colony-stack">
          <p>{asking.message}</p>
          <div className="colony-row">
            <colony-button variant="danger" onClick={() => asking.answer(true)}>
              {t('live.confirm')}
            </colony-button>
            <colony-button variant="ghost" onClick={() => asking.answer(false)}>
              {t('common.cancel')}
            </colony-button>
          </div>
        </div>
      </colony-modal>
    );
  }

  if (step) {
    return (
      <colony-modal key="params" open heading={step.title} oncolony-close={onClose}>
        <ParamsStep
          item={step}
          running={running}
          error={result && !result.ok ? result.message : null}
          onRun={(params) => void run(step, params)}
          onBack={() => setStep(null)}
        />
      </colony-modal>
    );
  }

  const activeRow = rows[active];
  let lastGroup = '';
  return (
    <colony-modal key="search" open heading={t('search.title')} oncolony-close={onClose}>
      <div className="colony-stack palette">
        <input
          ref={input}
          className="picker-search palette-input"
          type="search"
          autoFocus
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-activedescendant={activeRow ? `${listId}-${active}` : undefined}
          aria-label={t('search.label')}
          placeholder={t('search.placeholder')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setResult(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, rows.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && activeRow) {
              e.preventDefault();
              activeRow.run();
            }
          }}
        />
        {result ? (
          <p className={`palette-result${result.ok ? '' : ' is-error'}`} role="status">
            <colony-icon name={result.ok ? 'check' : 'alert'} size={14}></colony-icon>{' '}
            {result.message}
          </p>
        ) : null}
        <ErrorNote error={server.error} />
        <ul id={listId} className="palette-list" role="listbox" aria-label={t('search.results')}>
          {rows.map((r, i) => {
            const head = r.group !== lastGroup ? r.group : null;
            lastGroup = r.group;
            return (
              <li key={r.id} role="presentation">
                {head ? <div className="palette-group">{head}</div> : null}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`palette-row${i === active ? ' is-active' : ''}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => r.run()}
                >
                  {r.icon && /[:/]/.test(r.icon) ? (
                    <IconImg icon={r.icon} size={18} />
                  ) : (
                    <colony-icon name={r.glyph ?? 'search'} size={16}></colony-icon>
                  )}
                  <span className="palette-title">{r.title}</span>
                  {r.subtitle ? <small className="colony-muted">{r.subtitle}</small> : null}
                </div>
              </li>
            );
          })}
        </ul>
        {q.trim() && !rows.length && (server.isSuccess || q.trim().startsWith('!')) ? (
          <p className="colony-muted">{t('search.none')}</p>
        ) : null}
        {!q.trim() ? <p className="colony-muted">{t('search.hint')}</p> : null}
      </div>
    </colony-modal>
  );
}

function ParamsStep({
  item,
  running,
  error,
  onRun,
  onBack,
}: {
  item: SearchItem;
  running: boolean;
  error: string | null;
  onRun: (params: Record<string, unknown>) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const schema = item.paramsSchema!;
  const [value, setValue] = useState(() => withDefaults(schema, {}));
  const [errors, setErrors] = useState<FormErrors>({});
  return (
    <form
      className="colony-stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const errs = validateForm(t, schema, value);
        setErrors(errs);
        if (!Object.keys(errs).length) onRun(value);
      }}
    >
      {item.subtitle ? <p className="colony-muted">{item.subtitle}</p> : null}
      <SchemaForm schema={schema} value={value} onChange={setValue} errors={errors} />
      {error ? (
        <p className="palette-result is-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="colony-row">
        <colony-button type="submit" variant="primary" loading={running || undefined}>
          {t('search.run')}
        </colony-button>
        <colony-button variant="ghost" onClick={onBack}>
          {t('common.back')}
        </colony-button>
      </div>
    </form>
  );
}
