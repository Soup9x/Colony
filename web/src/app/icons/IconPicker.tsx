import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { get, iconFromSite, upload } from '../api.js';
import { useMe } from '../auth.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { ICON_SETS, iconSrc } from './icons.js';

interface Hit {
  ref: string;
  set: string;
  name: string;
  url: string;
}

/** An icon from a reference; the fallback (or nothing) without one or when it doesn't load. */
export function IconImg({
  icon,
  size = 20,
  className,
  fallback = null,
}: {
  icon: string | null | undefined;
  size?: number;
  className?: string;
  fallback?: ReactNode;
}) {
  const src = iconSrc(icon);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  if (!src || broken) return fallback;
  return (
    <img
      className={`colony-icon-img ${className ?? ''}`}
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

/** Current icon with Choose / Remove; opens the picker. */
export function IconField({
  label,
  value,
  onChange,
  site: address,
  appName,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (ref: string | null) => void;
  /** The app's address: offers its icon, and fetches it by itself while there's no icon. */
  site?: string | undefined;
  /** The app's name: the library icon of that name when the site has none to give. */
  appName?: string | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Colony fetches a site's icon for admins only.
  const isAdmin = useMe().data?.user.role === 'admin';
  const site = isAdmin ? address : undefined;
  const fetchIcon = useMutation({
    mutationFn: (url: string) => iconFromSite(url, appName),
    onSuccess: (ref) => onChange(ref),
  });
  // No icon yet and an address typed in: get the site's icon once the address stops changing.
  // Each address is tried once, so a site without one doesn't get asked on every keystroke.
  const tried = useRef(new Set<string>());
  const { mutate } = fetchIcon;
  useEffect(() => {
    if (value || !site || tried.current.has(site)) return;
    const h = setTimeout(() => {
      tried.current.add(site);
      mutate(site);
    }, 800);
    return () => clearTimeout(h);
  }, [site, value, mutate]);
  return (
    <div className="colony-field">
      <span className="field-caption">{label}</span>
      <div className="color-field-row icon-field">
        <span className="icon-preview">
          {value ? (
            <IconImg icon={value} size={28} />
          ) : (
            <colony-icon name="box" size={18}></colony-icon>
          )}
        </span>
        <colony-button size="sm" onClick={() => setOpen(true)}>
          {t(value ? 'icons.change' : 'icons.choose')}
        </colony-button>
        {site ? (
          <colony-button
            size="sm"
            variant="ghost"
            disabled={fetchIcon.isPending || undefined}
            onClick={() => {
              tried.current.add(site);
              fetchIcon.mutate(site);
            }}
          >
            {t('icons.fromSite')}
          </colony-button>
        ) : null}
        {value ? (
          <button type="button" className="link-button" onClick={() => onChange(null)}>
            {t('icons.remove')}
          </button>
        ) : null}
      </div>
      {fetchIcon.isPending ? (
        <span className="colony-hint" role="status">
          {t('icons.fetching')}
        </span>
      ) : fetchIcon.error ? (
        <span className="colony-hint" role="status">
          {fetchIcon.error instanceof Error ? fetchIcon.error.message : String(fetchIcon.error)}
        </span>
      ) : null}
      {open ? (
        <IconPicker
          onPick={(ref) => {
            onChange(ref);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * Pick an icon: search the icon library (cached by Colony, so it works offline after the
 * first use), upload an image (admins), or use an image URL.
 */
export function IconPicker({
  onPick,
  onClose,
}: {
  onPick: (ref: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const isAdmin = useMe().data?.user.role === 'admin';
  const [tab, setTab] = useState<'library' | 'upload' | 'url'>('library');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [set, setSet] = useState('');
  const [url, setUrl] = useState('');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const hits = useQuery({
    queryKey: ['icons', debounced, set],
    queryFn: () =>
      get<{ items: Hit[] }>(`/icons?q=${encodeURIComponent(debounced)}${set ? `&set=${set}` : ''}`),
    enabled: debounced.length > 0,
    staleTime: 5 * 60_000,
  });
  const send = useMutation({
    mutationFn: (f: File) =>
      upload<{ url: string }>('/uploads', f, f.type || 'application/octet-stream'),
    onSuccess: (r) => onPick(r.url),
  });
  const urlOk = /^https?:\/\/\S+$/i.test(url.trim());
  const fromSite = useMutation({
    mutationFn: (u: string) => iconFromSite(u),
    onSuccess: (ref) => onPick(ref),
  });

  return (
    <colony-modal open heading={t('icons.title')} oncolony-close={onClose}>
      <div className="colony-stack icon-picker">
        <div className="tab-row" role="tablist">
          {(isAdmin ? (['library', 'upload', 'url'] as const) : (['library', 'url'] as const)).map(
            (k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
              >
                {t(`icons.tabs.${k}`)}
              </button>
            ),
          )}
        </div>
        {tab === 'library' ? (
          <>
            <input
              className="picker-search"
              type="search"
              autoFocus
              value={q}
              placeholder={t('icons.searchPlaceholder')}
              aria-label={t('icons.search')}
              onChange={(e) => setQ(e.target.value)}
              // Enter here would submit the form of the dialog the picker was opened from.
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
              }}
            />
            <div className="colony-row" role="group" aria-label={t('icons.sets')}>
              {[{ id: '', name: t('icons.allSets') }, ...ICON_SETS].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`size-chip${set === s.id ? ' is-active' : ''}`}
                  aria-pressed={set === s.id}
                  onClick={() => setSet(s.id)}
                >
                  {s.name}
                </button>
              ))}
            </div>
            <ErrorNote error={hits.error} />
            {hits.data?.items.length ? (
              <div className="icon-grid">
                {hits.data.items.map((h) => (
                  <button
                    key={h.ref}
                    type="button"
                    className="icon-choice"
                    title={`${h.name} · ${ICON_SETS.find((s) => s.id === h.set)?.name ?? h.set}`}
                    aria-label={t('icons.use', {
                      name: h.name,
                      set: ICON_SETS.find((s) => s.id === h.set)?.name ?? h.set,
                    })}
                    onClick={() => onPick(h.ref)}
                  >
                    <img
                      src={h.url}
                      alt=""
                      width={32}
                      height={32}
                      loading="lazy"
                      onError={(e) => e.currentTarget.classList.add('is-broken')}
                    />
                    <span>{h.name}</span>
                    <small>{ICON_SETS.find((s) => s.id === h.set)?.name ?? h.set}</small>
                  </button>
                ))}
              </div>
            ) : debounced && hits.isSuccess ? (
              <p className="colony-muted">{t('icons.noMatch')}</p>
            ) : !debounced ? (
              <p className="colony-muted">{t('icons.hint')}</p>
            ) : null}
          </>
        ) : null}
        {tab === 'upload' ? (
          <div className="colony-stack">
            <p className="colony-muted">{t('icons.uploadHint')}</p>
            <div>
              <colony-button
                loading={send.isPending || undefined}
                onClick={() => file.current?.click()}
              >
                {t('icons.uploadButton')}
              </colony-button>
              <input
                ref={file}
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp,image/gif"
                aria-label={t('icons.uploadButton')}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) send.mutate(f);
                  e.target.value = '';
                }}
              />
            </div>
            <ErrorNote error={send.error} />
          </div>
        ) : null}
        {tab === 'url' ? (
          <form
            className="colony-stack"
            onSubmit={(e) => {
              e.preventDefault();
              // The picker usually sits inside another dialog's form: don't submit that one.
              e.stopPropagation();
              if (urlOk) onPick(url.trim());
            }}
          >
            <Field
              label={t('icons.url')}
              value={url}
              placeholder="https://…"
              maxLength={450}
              onChange={(e) => setUrl(e.target.value)}
            />
            {urlOk ? <IconImg icon={url.trim()} size={48} /> : null}
            <p className="colony-hint">{t('icons.urlHint')}</p>
            <div className="colony-row">
              <colony-button type="submit" disabled={!urlOk || undefined}>
                {t('icons.useUrl')}
              </colony-button>
              {isAdmin ? (
                <colony-button
                  variant="ghost"
                  disabled={!urlOk || fromSite.isPending || undefined}
                  onClick={() => fromSite.mutate(url.trim())}
                >
                  {t(fromSite.isPending ? 'icons.fetching' : 'icons.fromSite')}
                </colony-button>
              ) : null}
            </div>
            <ErrorNote error={fromSite.error} />
          </form>
        ) : null}
      </div>
    </colony-modal>
  );
}
