import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post, put } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { ThemeFields, themeErrors } from '../../components/ThemeFields.js';
import { setPreview, type Appearance, type Theme, type ThemeTokens } from '../../theme.js';

/**
 * Admin → Appearance: which theme dark and light mode use, saved themes (edited with a live
 * preview of the whole app), and global custom CSS. Changes reach open pages live.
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
  const a = q.data;
  if (!a) return <ErrorNote error={q.error} />;

  return (
    <div className="colony-stack">
      <h2>{t('appearance.title')}</h2>
      <ModeCard appearance={a} onSaved={refresh} />
      <colony-card heading={t('appearance.themes')}>
        <div className="colony-stack">
          <div className="table-wrap">
            <table className="data-table">
              <tbody>
                {a.themes.map((th) => (
                  <tr key={th.id} data-theme-row={th.name}>
                    <td>
                      <Swatches tokens={th.tokens} /> <strong>{th.name}</strong>
                      {th.builtIn ? (
                        <small className="colony-muted"> · {t('appearance.builtIn')}</small>
                      ) : null}
                      {a.dark === th.id || a.light === th.id ? (
                        <small className="colony-muted">
                          {' '}
                          · {t(a.dark === th.id ? 'appearance.usedDark' : 'appearance.usedLight')}
                        </small>
                      ) : null}
                    </td>
                    <td className="end">
                      <div className="colony-row row-end">
                        {th.builtIn ? null : (
                          <colony-button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditing({ theme: th })}
                          >
                            {t('appearance.edit')}
                          </colony-button>
                        )}
                        <colony-button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditing({ theme: null, from: th })}
                        >
                          {t('appearance.duplicate')}
                        </colony-button>
                        {th.builtIn ? null : (
                          <colony-button
                            size="sm"
                            variant="ghost"
                            label={t('appearance.deleteNamed', { name: th.name })}
                            onClick={() => remove.mutate(th.id)}
                          >
                            <colony-icon name="trash" size={14}></colony-icon>
                          </colony-button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ErrorNote error={remove.error} />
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

function Swatches({ tokens }: { tokens: ThemeTokens }) {
  // What the theme doesn't set comes from its base: the tokens of that base, which
  // `data-theme` gives this element whatever theme the page itself uses.
  const colors = [
    tokens.background ?? 'var(--colony-color-bg)',
    tokens.card ?? 'var(--colony-color-surface)',
    tokens.accent ?? 'var(--colony-color-accent)',
  ];
  return (
    <span className="theme-swatches" data-theme={tokens.base} aria-hidden="true">
      {colors.map((c, i) => (
        <span key={i} style={{ background: c }} />
      ))}
    </span>
  );
}

function ModeCard({ appearance: a, onSaved }: { appearance: Appearance; onSaved: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState(a.mode);
  const [dark, setDark] = useState(a.dark);
  const [light, setLight] = useState(a.light);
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
