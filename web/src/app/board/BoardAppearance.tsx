import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, upload, type BoardDoc } from '../api.js';
import { useMe } from '../auth.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field, SelectField } from '../components/Field.js';
import { ColorField, RangeField, ThemeFields, themeErrors } from '../components/ThemeFields.js';
import {
  setBoardLayer,
  type Appearance,
  type Background,
  type BoardTheme,
  type ThemeTokens,
} from '../theme.js';

const NO_BACKGROUND: Background = { kind: 'none' };

/**
 * A board's look: another theme and/or individual values on top, a background, and custom
 * CSS. Theme and CSS changes preview live on the board behind the dialog; the background
 * shows once saved.
 */
export function BoardAppearance({
  board,
  saving,
  error,
  onSave,
}: {
  board: BoardDoc;
  saving: boolean;
  error: unknown;
  onSave: (body: {
    theme: BoardTheme | null;
    background: Background | null;
    /** Admins only: it applies to the whole page. */
    customCss?: string;
  }) => void;
}) {
  const { t } = useTranslation();
  const isAdmin = useMe().data?.user.role === 'admin';
  const themes = useQuery({
    queryKey: ['appearance'],
    queryFn: () => get<Appearance>('/appearance'),
    staleTime: Infinity,
  });
  const [use, setUse] = useState(board.theme?.use ?? '');
  const [tokens, setTokens] = useState<Partial<ThemeTokens>>(board.theme?.tokens ?? {});
  const [bg, setBg] = useState<Background>(board.background ?? NO_BACKGROUND);
  const [css, setCss] = useState(board.customCss);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const send = useMutation({
    mutationFn: (f: File) =>
      upload<{ url: string }>('/uploads', f, f.type || 'application/octet-stream'),
    onSuccess: (r) => setBg((b) => ({ ...b, kind: 'image', image: r.url })),
  });

  const theme = (): BoardTheme | null =>
    use || Object.keys(tokens).length ? { use: use || null, tokens } : null;

  // Live preview of theme and CSS; leaving restores the saved board (BoardPage re-applies).
  useEffect(() => {
    setBoardLayer({ theme: theme(), customCss: css });
    // theme() reads use and tokens.
  }, [use, tokens, css]);
  useEffect(() => () => setBoardLayer({ theme: board.theme, customCss: board.customCss }), [board]);

  const setB = (p: Partial<Background>) => setBg((b) => ({ ...b, ...p }));

  return (
    <form
      className="colony-stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const bad =
          themeErrors(tokens) ??
          themeErrors({ accent: bg.color, background: bg.from, card: bg.to });
        if (bad) return setProblem(t('theme.badColorAny'));
        if (bg.kind === 'image' && !bg.image) return setProblem(t('board.bg.needImage'));
        setProblem(null);
        onSave({
          theme: theme(),
          background: bg.kind === 'none' ? null : bg,
          ...(isAdmin ? { customCss: css } : {}),
        });
      }}
    >
      <fieldset className="settings-options">
        <legend>{t('board.look.theme')}</legend>
        <SelectField
          label={t('board.look.useTheme')}
          value={use}
          onChange={setUse}
          options={[
            { value: '', label: t('board.look.globalTheme') },
            ...(themes.data?.themes ?? []).map((th) => ({ value: th.id, label: th.name })),
          ]}
        />
        <p className="colony-muted">{t('board.look.adjustHint')}</p>
        <ThemeFields value={tokens} onChange={setTokens} />
      </fieldset>

      <fieldset className="settings-options">
        <legend>{t('board.bg.title')}</legend>
        <SelectField
          label={t('board.bg.kind')}
          value={bg.kind}
          onChange={(v) => setB({ kind: v as Background['kind'] })}
          options={(['none', 'color', 'gradient', 'image'] as const).map((k) => ({
            value: k,
            label: t(`board.bg.kinds.${k}`),
          }))}
        />
        {bg.kind === 'color' ? (
          <ColorField
            label={t('board.bg.color')}
            value={bg.color}
            onChange={(v) => setB({ color: v })}
          />
        ) : null}
        {bg.kind === 'gradient' ? (
          <>
            <div className="field-pair">
              <ColorField
                label={t('board.bg.from')}
                value={bg.from}
                onChange={(v) => setB({ from: v })}
              />
              <ColorField
                label={t('board.bg.to')}
                value={bg.to}
                onChange={(v) => setB({ to: v })}
              />
            </div>
            <RangeField
              label={t('board.bg.angle')}
              value={bg.angle}
              fallback={135}
              min={0}
              max={360}
              step={5}
              unit="°"
              onChange={(v) => setB({ angle: v })}
            />
          </>
        ) : null}
        {bg.kind === 'image' ? (
          <>
            {isAdmin ? (
              <div className="colony-row">
                <colony-button
                  size="sm"
                  loading={send.isPending || undefined}
                  onClick={() => file.current?.click()}
                >
                  {t('board.bg.upload')}
                </colony-button>
                <input
                  ref={file}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  aria-label={t('board.bg.upload')}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) send.mutate(f);
                    e.target.value = '';
                  }}
                />
              </div>
            ) : null}
            <Field
              label={t('board.bg.image')}
              value={bg.image ?? ''}
              placeholder="https://…"
              maxLength={2000}
              onChange={(e) => setB({ image: e.target.value.trim() || null })}
            />
            <ErrorNote error={send.error} />
            <div className="field-pair">
              <SelectField
                label={t('board.bg.fit')}
                value={bg.fit ?? 'cover'}
                onChange={(v) => setB({ fit: v as Background['fit'] })}
                options={(['cover', 'contain', 'tile', 'center'] as const).map((k) => ({
                  value: k,
                  label: t(`board.bg.fits.${k}`),
                }))}
              />
              <RangeField
                label={t('board.bg.blur')}
                value={bg.blur}
                fallback={0}
                min={0}
                max={40}
                step={1}
                unit="px"
                onChange={(v) => setB({ blur: v })}
              />
            </div>
          </>
        ) : null}
        {bg.kind !== 'none' ? (
          <RangeField
            label={t('board.bg.dim')}
            value={bg.dim}
            fallback={0}
            min={0}
            max={0.9}
            step={0.05}
            onChange={(v) => setB({ dim: v })}
          />
        ) : null}
      </fieldset>

      {isAdmin ? (
        <fieldset className="settings-options">
          <legend>{t('board.look.customCss')}</legend>
          <p className="colony-muted">{t('board.look.customCssHint')}</p>
          <textarea
            className="colony-input code-area"
            aria-label={t('board.look.customCss')}
            spellCheck={false}
            value={css}
            maxLength={65_536}
            onChange={(e) => setCss(e.target.value)}
          />
        </fieldset>
      ) : null}

      {problem ? <p className="colony-error">{problem}</p> : null}
      <ErrorNote error={error} />
      <div className="colony-row">
        <colony-button type="submit" variant="primary" loading={saving || undefined}>
          {t('common.save')}
        </colony-button>
      </div>
    </form>
  );
}
