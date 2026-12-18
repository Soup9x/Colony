import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  get,
  type BoardItem,
  type Integration,
  type ItemAppearance,
  type LookupHit,
  type WidgetType,
} from '../api.js';
import { Field, SelectField } from '../components/Field.js';
import { ColorField } from '../components/ThemeFields.js';
import { IconField } from '../icons/IconPicker.js';
import {
  SchemaForm,
  validateForm,
  withDefaults,
  type FormErrors,
} from '../components/SchemaForm.js';

export interface Size {
  w: number;
  h: number;
}

/** "WxH" → size; anything else → null. */
export function parseSize(s: string): Size | null {
  const m = /^(\d{1,2})x(\d{1,3})$/.exec(s);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/** A widget's sizes from its manifest; 4×2 if it declares none we understand. */
export function sizesOf(w: WidgetType): Size[] {
  const sizes = w.sizes.map(parseSize).filter((s): s is Size => s !== null);
  return sizes.length ? sizes : [{ w: 4, h: 2 }];
}

/** Pick a section or a widget (and its size), searchable, grouped by module. */
export function WidgetPicker({
  widgets,
  onPick,
  onClose,
}: {
  widgets: WidgetType[];
  onPick: (w: WidgetType | null, size: Size) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = (w: WidgetType) =>
      !needle ||
      [w.name, w.description ?? '', w.moduleId].some((s) => s.toLowerCase().includes(needle));
    const by = new Map<string, WidgetType[]>();
    for (const w of widgets.filter(hit)) by.set(w.moduleId, [...(by.get(w.moduleId) ?? []), w]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [widgets, q]);
  const showSection =
    !q.trim() || t('board.section.name').toLowerCase().includes(q.trim().toLowerCase());

  return (
    <colony-modal open heading={t('board.addTitle')} oncolony-close={onClose}>
      <div className="colony-stack picker">
        <input
          className="picker-search"
          type="search"
          autoFocus
          aria-label={t('board.picker.search')}
          placeholder={t('board.picker.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {showSection ? (
          <ul className="add-list">
            <li>
              <button
                type="button"
                className="add-option"
                onClick={() => onPick(null, { w: 12, h: 4 })}
              >
                <colony-icon name="section" size={18}></colony-icon>
                <span>
                  <strong>{t('board.section.name')}</strong>
                  <small className="colony-muted">{t('board.section.description')}</small>
                </span>
              </button>
            </li>
          </ul>
        ) : null}
        {groups.map(([moduleId, list]) => (
          <section key={moduleId} className="picker-group" aria-label={moduleId}>
            <h3 className="picker-module">{moduleId}</h3>
            <ul className="add-list">
              {list.map((w) => {
                const sizes = sizesOf(w);
                return (
                  <li key={w.key} className="picker-row">
                    <button
                      type="button"
                      className="add-option"
                      onClick={() => onPick(w, sizes[0]!)}
                    >
                      <colony-icon name="grid" size={18}></colony-icon>
                      <span>
                        <strong>{w.name}</strong>
                        {w.description ? (
                          <small className="colony-muted">{w.description}</small>
                        ) : null}
                      </span>
                    </button>
                    {sizes.length > 1 ? (
                      <span
                        className="picker-sizes"
                        role="group"
                        aria-label={t('board.picker.size')}
                      >
                        {sizes.map((s) => (
                          <button
                            key={`${s.w}x${s.h}`}
                            type="button"
                            className="size-chip"
                            aria-label={t('board.picker.addSize', { name: w.name, w: s.w, h: s.h })}
                            onClick={() => onPick(w, s)}
                          >
                            {s.w}×{s.h}
                          </button>
                        ))}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {widgets.length === 0 ? <p className="colony-muted">{t('board.noWidgets')}</p> : null}
        {widgets.length > 0 && groups.length === 0 && !showSection ? (
          <p className="colony-muted">{t('board.picker.noMatch')}</p>
        ) : null}
      </div>
    </colony-modal>
  );
}

type Patch = Partial<
  Pick<BoardItem, 'title' | 'collapsed' | 'appearance' | 'options' | 'integrationId'>
>;

/** Full integration type keys a widget accepts (own type ids are relative to its module). */
export function bindingTypes(w: WidgetType): string[] {
  return (w.integrationTypes ?? []).map((x) =>
    x === '*' || x.includes('.') ? x : `${w.moduleId}.${x}`,
  );
}

/** Title, look and (for widgets) the options form generated from the widget's schema. */
export function ItemSettingsDialog({
  item,
  type,
  onSave,
  onClose,
}: {
  item: BoardItem;
  type: WidgetType | undefined;
  onSave: (patch: Patch) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const schema = type?.optionsSchema;
  const [title, setTitle] = useState(item.title ?? '');
  const [appearance, setAppearance] = useState<ItemAppearance>(item.appearance);
  const [collapsed, setCollapsed] = useState(item.collapsed);
  const [options, setOptions] = useState(() =>
    schema ? withDefaults(schema, item.options) : item.options,
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [integrationId, setIntegrationId] = useState<number | null>(item.integrationId ?? null);
  const section = item.kind === 'section';
  const accepts = type && !section ? bindingTypes(type) : [];
  const integrations = useQuery({
    queryKey: ['integrations'],
    queryFn: () => get<{ items: Integration[] }>('/integrations'),
    enabled: accepts.length > 0,
  });
  const choices = (integrations.data?.items ?? []).filter(
    (x) => accepts.includes('*') || accepts.includes(x.type),
  );
  const set = (p: Partial<ItemAppearance>) => setAppearance((a) => ({ ...a, ...p }));

  return (
    <colony-modal
      open
      heading={t(section ? 'board.itemSettings.sectionTitle' : 'board.itemSettings.widgetTitle', {
        name: item.title || type?.name || item.widget || '',
      })}
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const errs = schema ? validateForm(t, schema, options) : {};
          if (appearance.accent && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(appearance.accent)) {
            errs['/accent'] = t('theme.badColorAny');
          }
          setErrors(errs);
          if (Object.keys(errs).length) return;
          onSave({
            title: title.trim() || null,
            appearance,
            ...(section
              ? { collapsed }
              : { options, ...(accepts.length ? { integrationId } : {}) }),
          });
        }}
      >
        <Field
          label={t('board.itemSettings.title')}
          value={title}
          maxLength={100}
          placeholder={section ? t('board.section.untitled') : (type?.name ?? '')}
          onChange={(e) => setTitle(e.target.value)}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={(appearance.showTitle ?? type?.appearance?.showTitle) !== false}
            onChange={(e) => set({ showTitle: e.target.checked })}
          />
          <span>{t('board.itemSettings.showTitle')}</span>
        </label>
        {section ? (
          <label className="check">
            <input
              type="checkbox"
              checked={collapsed}
              onChange={(e) => setCollapsed(e.target.checked)}
            />
            <span>{t('board.itemSettings.collapsedDefault')}</span>
          </label>
        ) : (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={appearance.card === 'transparent'}
                onChange={(e) => set({ card: e.target.checked ? 'transparent' : 'solid' })}
              />
              <span>{t('board.itemSettings.transparent')}</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={appearance.border !== false}
                onChange={(e) => set({ border: e.target.checked })}
              />
              <span>{t('board.itemSettings.border')}</span>
            </label>
            <div className="field-pair">
              <IconField
                label={t('board.itemSettings.icon')}
                value={appearance.icon}
                onChange={(icon) => set({ icon })}
              />
              <SelectField
                label={t('board.itemSettings.iconSize')}
                value={appearance.iconSize ?? 'md'}
                onChange={(v) => set({ iconSize: v as ItemAppearance['iconSize'] })}
                options={(['sm', 'md', 'lg'] as const).map((k) => ({
                  value: k,
                  label: t(`board.itemSettings.iconSizes.${k}`),
                }))}
              />
            </div>
            <div className="field-pair">
              <ColorField
                label={t('board.itemSettings.accent')}
                value={appearance.accent}
                placeholder={t('board.itemSettings.themeAccent')}
                onChange={(v) => set({ accent: v })}
              />
              <SelectField
                label={t('board.itemSettings.badge')}
                value={appearance.badge ?? 'pill'}
                onChange={(v) => set({ badge: v as ItemAppearance['badge'] })}
                options={(['pill', 'dot', 'none'] as const).map((b) => ({
                  value: b,
                  label: t(`board.itemSettings.badges.${b}`),
                }))}
              />
            </div>
            {errors['/accent'] ? <p className="colony-error">{errors['/accent']}</p> : null}
          </>
        )}
        {accepts.length ? (
          <SelectField
            label={t('board.itemSettings.integration')}
            value={integrationId ? String(integrationId) : ''}
            onChange={(v) => setIntegrationId(v ? Number(v) : null)}
            options={[
              { value: '', label: t('board.itemSettings.noIntegration') },
              ...choices.map((x) => ({ value: String(x.id), label: x.name })),
            ]}
            hint={t('board.itemSettings.integrationHint')}
          />
        ) : null}
        {!section && schema?.properties && Object.keys(schema.properties).length ? (
          <fieldset className="settings-options">
            <legend>{t('board.itemSettings.options')}</legend>
            <SchemaForm
              schema={schema}
              value={options}
              onChange={setOptions}
              errors={errors}
              lookup={(name, q) =>
                get<{ items: LookupHit[] }>(
                  `/lookups/${type!.moduleId}.${name}?q=${encodeURIComponent(q)}`,
                ).then((r) => r.items)
              }
            />
          </fieldset>
        ) : null}
        {!section && !type ? <p className="colony-muted">{t('board.item.unavailable')}</p> : null}
        <div className="colony-row">
          <colony-button type="submit">{t('common.save')}</colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
