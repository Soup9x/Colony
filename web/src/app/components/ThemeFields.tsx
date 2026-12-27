import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { FONTS, type ThemeTokens } from '../theme.js';
import { SelectField } from './Field.js';

/** Hex color with a swatch picker; empty = not set (the theme's or base's own color). */
export function ColorField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  placeholder?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const valid = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  return (
    <div className="colony-field color-field">
      <label htmlFor={id}>{label}</label>
      <div className="color-field-row">
        <input
          type="color"
          className="color-swatch"
          aria-label={t('theme.pick', { name: label })}
          value={valid ? value : '#000000'}
          data-unset={!value || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <input
          id={id}
          className="colony-input"
          value={value ?? ''}
          placeholder={placeholder ?? t('theme.default')}
          maxLength={7}
          spellCheck={false}
          onChange={(e) => {
            const v = e.target.value.trim();
            onChange(v ? (v.startsWith('#') ? v : `#${v}`) : null);
          }}
        />
        {value ? (
          <button type="button" className="link-button" onClick={() => onChange(null)}>
            {t('theme.reset')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A slider whose "not set" state is explicit (shows the inherited value, with Reset). */
export function RangeField({
  label,
  value,
  fallback,
  min,
  max,
  step,
  unit = '',
  onChange,
}: {
  label: string;
  value: number | undefined;
  fallback: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const shown = value ?? fallback;
  return (
    <div className="colony-field range-field">
      <label htmlFor={id}>
        {label}{' '}
        <span className="colony-muted">
          {Number.isInteger(step) ? shown : shown.toFixed(2)}
          {unit}
          {value === undefined ? ` · ${t('theme.default')}` : ''}
        </span>
      </label>
      <div className="color-field-row">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={shown}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {value !== undefined ? (
          <button type="button" className="link-button" onClick={() => onChange(undefined)}>
            {t('theme.reset')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export const THEME_DEFAULTS = { cardOpacity: 1, radius: 8, density: 1, gap: 12 };

/**
 * The values of a theme. `withBase` for a whole theme (dark or light base); without it,
 * for overrides on top of another theme, where every value may stay unset.
 */
export function ThemeFields({
  value,
  onChange,
  withBase,
}: {
  value: Partial<ThemeTokens>;
  onChange: (v: Partial<ThemeTokens>) => void;
  withBase?: boolean;
}) {
  const { t } = useTranslation();
  const set = <K extends keyof ThemeTokens>(k: K, v: ThemeTokens[K] | null | undefined) => {
    const next = { ...value };
    if (v === null || v === undefined) delete next[k];
    else next[k] = v;
    onChange(next);
  };
  return (
    <div className="colony-stack theme-fields">
      {withBase ? (
        <SelectField
          label={t('theme.base')}
          value={value.base ?? 'dark'}
          onChange={(v) => set('base', v as 'dark' | 'light')}
          options={[
            { value: 'dark', label: t('theme.dark') },
            { value: 'light', label: t('theme.light') },
          ]}
        />
      ) : null}
      <div className="field-pair">
        <ColorField
          label={t('theme.accent')}
          value={value.accent}
          onChange={(v) => set('accent', v)}
        />
        <ColorField
          label={t('theme.background')}
          value={value.background}
          onChange={(v) => set('background', v)}
        />
      </div>
      <div className="field-pair">
        <ColorField label={t('theme.card')} value={value.card} onChange={(v) => set('card', v)} />
        <ColorField label={t('theme.text')} value={value.text} onChange={(v) => set('text', v)} />
      </div>
      <div className="field-pair">
        <SelectField
          label={t('theme.font')}
          value={value.font ?? ''}
          onChange={(v) => set('font', (v || undefined) as ThemeTokens['font'])}
          options={[
            { value: '', label: t('theme.default') },
            ...FONTS.map((f) => ({ value: f, label: t(`theme.fonts.${f}`) })),
          ]}
        />
      </div>
      <div className="field-pair">
        <RangeField
          label={t('theme.cardOpacity')}
          value={value.cardOpacity}
          fallback={THEME_DEFAULTS.cardOpacity}
          min={0.2}
          max={1}
          step={0.05}
          onChange={(v) => set('cardOpacity', v)}
        />
        <RangeField
          label={t('theme.radius')}
          value={value.radius}
          fallback={THEME_DEFAULTS.radius}
          min={0}
          max={24}
          step={1}
          unit="px"
          onChange={(v) => set('radius', v)}
        />
      </div>
      <div className="field-pair">
        <RangeField
          label={t('theme.gap')}
          value={value.gap}
          fallback={THEME_DEFAULTS.gap}
          min={0}
          max={32}
          step={1}
          unit="px"
          onChange={(v) => set('gap', v)}
        />
        <RangeField
          label={t('theme.density')}
          value={value.density}
          fallback={THEME_DEFAULTS.density}
          min={0.75}
          max={1.25}
          step={0.05}
          onChange={(v) => set('density', v)}
        />
      </div>
    </div>
  );
}

/** Validation the server does too: colors must be #rrggbb or #rgb. */
export function themeErrors(v: Partial<ThemeTokens>): string | null {
  for (const k of ['accent', 'background', 'card', 'text'] as const) {
    const c = v[k];
    if (c && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) return k;
  }
  return null;
}
