import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post, put } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { THEME_DEFAULTS, ThemeFields, themeErrors } from '../../components/ThemeFields.js';
import {
  getTheme,
  setPreview,
  setTheme,
  themeVars,
  type Appearance,
  type Theme,
  type ThemeTokens,
} from '../../theme.js';

/**
 * Admin → Appearance: which theme dark and light mode use, a gallery of the built-in themes
 * and your own (edited with a live preview of the whole app), and global custom CSS. Changes reach open pages live.
 */
export function AppearancePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['appearance'], queryFn: () => get<Appearance>('/appearance') });
  const [editing, setEditing] = useState<{ theme: Theme | null; from?: Theme } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['appearance'] });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/themes/${id}`),
    onSuccess: refresh,
  });
  // A dark theme becomes the one for dark mode, a light theme for light mode. This browser
  // switches to that mode, so whoever chose the theme sees it.
  const use = useMutation({
    mutationFn: (th: Theme) => put<Appearance>('/appearance', { [th.tokens.base]: th.id }),
    onSuccess: (next, th) => {
      qc.setQueryData(['appearance'], next);
      if (getTheme() !== th.tokens.base) setTheme(th.tokens.base);
    },
  });
  const a = q.data;
  if (!a) return <ErrorNote error={q.error} />;
  const builtIn = (base: ThemeTokens['base']) =>
    a.themes.filter((th) => th.builtIn && th.tokens.base === base);
  const groups: [string, Theme[]][] = [
    [t('appearance.darkThemes'), builtIn('dark')],
    [t('appearance.lightThemes'), builtIn('light')],
    [t('appearance.yourThemes'), a.themes.filter((th) => !th.builtIn)],
  ];

  return (
    <div className="colony-stack">
      <h2>{t('appearance.title')}</h2>
      <ModeCard appearance={a} onSaved={refresh} />
      <colony-card heading={t('appearance.themes')}>
        <div className="colony-stack">
          <p className="colony-muted">{t('appearance.themesHint')}</p>
          <ErrorNote error={use.error ?? remove.error} />
          {groups.map(([heading, themes]) => (
            <section key={heading} className="colony-stack" aria-label={heading}>
              <h3 className="theme-group">{heading}</h3>
              {themes.length ? (
                <ul className="theme-gallery">
                  {themes.map((th) => (
                    <ThemeTile
                      key={th.id}
                      theme={th}
                      appearance={a}
                      onUse={() => use.mutate(th)}
                      onEdit={() => setEditing({ theme: th })}
                      onDuplicate={() => setEditing({ theme: null, from: th })}
                      onDelete={() => remove.mutate(th.id)}
                    />
                  ))}
                </ul>
              ) : (
                <p className="colony-muted">{t('appearance.noThemes')}</p>
              )}
            </section>
          ))}
          <div>
            <colony-button size="sm" onClick={() => setEditing({ theme: null })}>
              <colony-icon name="plus" size={14}></colony-icon> {t('appearance.newTheme')}
            </colony-button>
          </div>
        </div>
      </colony-card>
      <CustomCssCard appearance={a} onSaved={refresh} />
      {editing ? (
        <ThemeDialog
          theme={editing.theme}
          from={editing.from}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** One theme in the gallery: what it looks like, where it's used, and what can be done with it. */
function ThemeTile({
  theme: th,
  appearance: a,
  onUse,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  theme: Theme;
  appearance: Appearance;
  onUse: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const used = [
    ...(a.dark === th.id ? [t('appearance.usedDark')] : []),
    ...(a.light === th.id ? [t('appearance.usedLight')] : []),
  ];
  return (
    <li className="theme-tile" data-theme-tile={th.id} data-used={used.length ? '' : undefined}>
      <ThemePicture tokens={th.tokens} />
      <div className="theme-tile-name">
        <strong>{th.name}</strong>
        {used.map((u) => (
          <colony-badge key={u} tone="accent">
            {u}
          </colony-badge>
        ))}
      </div>
      <div className="colony-row">
        {a[th.tokens.base] === th.id ? null : (
          <colony-button
            size="sm"
            label={t('appearance.useNamed', { name: th.name })}
            onClick={onUse}
          >
            {t('appearance.use')}
          </colony-button>
        )}
        {th.builtIn ? null : (
          <colony-button
            size="sm"
            variant="ghost"
            label={t('appearance.editNamed', { name: th.name })}
            onClick={onEdit}
          >
            {t('appearance.edit')}
          </colony-button>
        )}
        <colony-button
          size="sm"
          variant="ghost"
          label={t('appearance.duplicateNamed', { name: th.name })}
          onClick={onDuplicate}
        >
          {t('appearance.duplicate')}
        </colony-button>
        {th.builtIn ? null : (
          <colony-button
            size="sm"
            variant="ghost"
            label={t('appearance.deleteNamed', { name: th.name })}
            onClick={onDelete}
          >
            <colony-icon name="trash" size={14}></colony-icon>
          </colony-button>
        )}
      </div>
    </li>
  );
}

/**
 * A small board drawn with the theme's own tokens. `data-theme` gives this element the
 * tokens of the theme's base, whatever theme the page itself uses; the theme's values go on
 * top. Corners and font are always set, since the page's would be inherited.
 */
function ThemePicture({ tokens }: { tokens: ThemeTokens }) {
  const vars = themeVars({ radius: THEME_DEFAULTS.radius, font: 'system', ...tokens });
  return (
    <div
      className="theme-picture"
      data-theme={tokens.base}
      style={vars as CSSProperties}
      aria-hidden="true"
    >
      <div className="theme-picture-bar">
        <i />
        <span>Colony</span>
      </div>
      <div className="theme-picture-cards">
        <div>
          <b>42%</b>
          <small>CPU</small>
          <i className="theme-picture-meter" />
        </div>
        <div>
          <b>Aa</b>
          <i className="theme-picture-line" />
          <i className="theme-picture-button" />
        </div>
      </div>
    </div>
  );
}

function ModeCard({ appearance: a, onSaved }: { appearance: Appearance; onSaved: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState(a.mode);
  const [dark, setDark] = useState(a.dark);
  const [light, setLight] = useState(a.light);
  // The gallery changes these too.
  useEffect(() => setDark(a.dark), [a.dark]);
  useEffect(() => setLight(a.light), [a.light]);
  const save = useMutation({
    mutationFn: () => put('/appearance', { mode, dark, light }),
    onSuccess: onSaved,
  });
  const options = a.themes.map((th) => ({ value: th.id, label: th.name }));
  return (
    <colony-card heading={t('appearance.modeTitle')}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <SelectField
          label={t('appearance.mode')}
          value={mode}
          onChange={(v) => setMode(v as Appearance['mode'])}
          options={[
            { value: 'dark', label: t('theme.dark') },
            { value: 'light', label: t('theme.light') },
            { value: 'auto', label: t('appearance.auto') },
          ]}
          hint={t('appearance.modeHint')}
        />
        <div className="field-pair">
          <SelectField
            label={t('appearance.darkTheme')}
            value={dark}
            onChange={setDark}
            options={options}
          />
          <SelectField
            label={t('appearance.lightTheme')}
            value={light}
            onChange={setLight}
            options={options}
          />
        </div>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
        </div>
      </form>
    </colony-card>
  );
}

function CustomCssCard({
  appearance: a,
  onSaved,
}: {
  appearance: Appearance;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [css, setCss] = useState(a.customCss);
  const save = useMutation({
    mutationFn: () => put('/appearance', { customCss: css }),
    onSuccess: onSaved,
  });
  return (
    <colony-card heading={t('appearance.customCss')}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="colony-muted">{t('appearance.customCssHint')}</p>
        <textarea
          className="colony-input code-area"
          aria-label={t('appearance.customCss')}
          spellCheck={false}
          value={css}
          maxLength={65_536}
          onChange={(e) => setCss(e.target.value)}
        />
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
        </div>
      </form>
    </colony-card>
  );
}

/** Create, duplicate or edit a theme. The whole app previews it while the dialog is open. */
function ThemeDialog({
  theme,
  from,
  onClose,
  onSaved,
}: {
  theme: Theme | null;
  from?: Theme | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(
    theme?.name ?? (from ? t('appearance.copyName', { name: from.name }) : ''),
  );
  const [tokens, setTokens] = useState<Partial<ThemeTokens>>(
    theme?.tokens ?? from?.tokens ?? { base: 'dark' },
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPreview({ tokens: { base: 'dark', ...tokens } });
  }, [tokens]);
  useEffect(() => () => setPreview(null), []);

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), tokens: { base: 'dark', ...tokens } };
      return theme ? patch(`/themes/${theme.id}`, body) : post('/themes', body);
    },
    onSuccess: onSaved,
  });

  return (
    <colony-modal
      open
      heading={theme ? t('appearance.editTitle', { name: theme.name }) : t('appearance.newTheme')}
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const bad = themeErrors(tokens);
          if (!name.trim()) return setError(t('schemaForm.required'));
          if (bad) return setError(t('theme.badColor', { name: t(`theme.${bad}`) }));
          setError(null);
          save.mutate();
        }}
      >
        <p className="colony-muted">{t('appearance.previewHint')}</p>
        <Field
          label={t('appearance.name')}
          value={name}
          maxLength={60}
          error={error}
          onChange={(e) => setName(e.target.value)}
        />
        <ThemeFields value={tokens} onChange={setTokens} withBase />
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
