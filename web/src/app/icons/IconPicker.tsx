import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, upload } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { ICON_SETS, iconSrc } from './icons.js';

interface Hit {
  ref: string;
  set: string;
  name: string;
  url: string;
}

/** An icon (or nothing) from a reference; broken images hide themselves. */
export function IconImg({
  icon,
  size = 20,
  className,
}: {
  icon: string | null | undefined;
  size?: number;
  className?: string;
}) {
  const src = iconSrc(icon);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  if (!src || broken) return null;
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
}: {
  label: string;
  value: string | null | undefined;
  onChange: (ref: string | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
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
        {value ? (
          <button type="button" className="link-button" onClick={() => onChange(null)}>
            {t('icons.remove')}
          </button>
        ) : null}
      </div>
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
 * first use), upload an image, or use an image URL.
 */
export function IconPicker({
  onPick,
  onClose,
}: {
  onPick: (ref: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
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

  return (
    <colony-modal open heading={t('icons.title')} oncolony-close={onClose}>
      <div className="colony-stack icon-picker">
        <div className="tab-row" role="tablist">
          {(['library', 'upload', 'url'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(`icons.tabs.${k}`)}
            </button>
          ))}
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
            <div>
              <colony-button type="submit" disabled={!urlOk || undefined}>
                {t('icons.useUrl')}
              </colony-button>
            </div>
          </form>
        ) : null}
      </div>
    </colony-modal>
  );
}
