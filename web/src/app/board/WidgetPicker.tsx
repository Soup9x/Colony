import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WidgetType } from '../api.js';
import { byCategory } from '../moduleCategories.js';
import { moduleIcon, widgetIcon } from './widgetIcons.js';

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

const OPEN_KEY = 'colony-picker-open';
/** Up to this many modules, everything starts unfolded: there's nothing to get lost in. */
const FEW_MODULES = 3;

function storedOpen(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? 'null') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

interface Group {
  id: string;
  name: string;
  description: string | undefined;
  widgets: WidgetType[];
}

/** Widgets by module, by name; with a search, only the matching ones. */
export function groupWidgets(widgets: WidgetType[], query: string): Group[] {
  const needle = query.trim().toLowerCase();
  const by = new Map<string, Group>();
  for (const w of widgets) {
    const name = w.moduleName ?? w.moduleId;
    if (
      needle &&
      ![w.name, w.description ?? '', w.moduleId, name].some((s) => s.toLowerCase().includes(needle))
    )
      continue;
    const g = by.get(w.moduleId) ?? {
      id: w.moduleId,
      name,
      description: w.moduleDescription,
      widgets: [],
    };
    g.widgets.push(w);
    by.set(w.moduleId, g);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Pick a section or a widget and its size. Modules are listed by category, and each folds
 * (remembered in this browser); a search looks through all of them, folded or not.
 */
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
  const [stored, setStored] = useState(storedOpen);
  const searching = q.trim() !== '';
  const all = useMemo(() => groupWidgets(widgets, ''), [widgets]);
  const groups = useMemo(() => groupWidgets(widgets, q), [widgets, q]);
  const open = stored ?? (all.length <= FEW_MODULES ? all.map((g) => g.id) : []);
  const allOpen = all.every((g) => open.includes(g.id));
  const setOpen = (ids: string[]) => {
    setStored(ids);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(ids));
    } catch {
      // Storage is off or full: it still folds, it just isn't remembered.
    }
  };
  const showSection =
    !searching || t('board.section.name').toLowerCase().includes(q.trim().toLowerCase());

  return (
    <colony-modal open heading={t('board.addTitle')} width="1040px" oncolony-close={onClose}>
      <div className="picker">
        <div className="picker-bar">
          <input
            className="picker-search"
            type="search"
            autoFocus
            aria-label={t('board.picker.search')}
            placeholder={t('board.picker.search')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {!searching && all.length > 1 ? (
            <colony-button
              variant="ghost"
              onClick={() => setOpen(allOpen ? [] : all.map((g) => g.id))}
            >
              {t(allOpen ? 'board.picker.collapseAll' : 'board.picker.expandAll')}
            </colony-button>
          ) : null}
        </div>
        <div className="picker-results">
          {showSection ? (
            <div className="picker-card picker-section">
              <span className="picker-icon">
                <colony-icon name="section" size={22}></colony-icon>
              </span>
              <div className="picker-text">
                <strong>{t('board.section.name')}</strong>
                <small className="colony-muted">{t('board.section.description')}</small>
              </div>
              <colony-button
                size="sm"
                label={t('board.picker.addSection')}
                onClick={() => onPick(null, { w: 12, h: 4 })}
              >
                {t('board.add')}
              </colony-button>
            </div>
          ) : null}
          {byCategory(groups).map((c) => (
            <section key={c.key} className="picker-category">
              <h3>{t(`moduleCategory.${c.key}`)}</h3>
              {c.items.map((g) => (
                <PickerGroup
                  key={g.id}
                  group={g}
                  open={searching || open.includes(g.id)}
                  onToggle={
                    searching
                      ? null
                      : () =>
                          setOpen(
                            open.includes(g.id) ? open.filter((x) => x !== g.id) : [...open, g.id],
                          )
                  }
                  onPick={onPick}
                />
              ))}
            </section>
          ))}
          {widgets.length === 0 ? <p className="colony-muted">{t('board.noWidgets')}</p> : null}
          {widgets.length > 0 && groups.length === 0 && !showSection ? (
            <p className="colony-muted">{t('board.picker.noMatch')}</p>
          ) : null}
        </div>
      </div>
    </colony-modal>
  );
}

function PickerGroup({
  group,
  open,
  onToggle,
  onPick,
}: {
  group: Group;
  open: boolean;
  /** null: can't fold now (search results always show). */
  onToggle: (() => void) | null;
  onPick: (w: WidgetType, size: Size) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const title = (
    <>
      <span className="picker-icon">
        <colony-icon name={moduleIcon(group.id)} size={20}></colony-icon>
      </span>
      <span className="picker-text">
        <strong>{group.name}</strong>
        {group.description ? (
          <small className="colony-muted picker-about">{group.description}</small>
        ) : null}
      </span>
      <small className="colony-muted picker-count">
        {t('board.picker.count', { count: group.widgets.length })}
      </small>
    </>
  );
  return (
    <section className="picker-group">
      <h4>
        {onToggle ? (
          <button
            type="button"
            className="picker-head"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={onToggle}
          >
            {title}
            <colony-icon name={open ? 'chevron-down' : 'chevron-right'} size={18}></colony-icon>
          </button>
        ) : (
          <span className="picker-head">{title}</span>
        )}
      </h4>
      {open ? (
        <ul id={listId} className="picker-grid">
          {group.widgets.map((w) => (
            <WidgetCard key={w.key} widget={w} onPick={onPick} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function WidgetCard({
  widget: w,
  onPick,
}: {
  widget: WidgetType;
  onPick: (w: WidgetType, size: Size) => void;
}) {
  const { t } = useTranslation();
  const sizes = sizesOf(w);
  const [chosen, setChosen] = useState(0);
  const size = sizes[chosen] ?? sizes[0]!;
  return (
    <li className="picker-card">
      <span className="picker-icon">
        <colony-icon name={widgetIcon(w)} size={22}></colony-icon>
      </span>
      <div className="picker-text">
        <strong>{w.name}</strong>
        {w.description ? <small className="colony-muted">{w.description}</small> : null}
      </div>
      <div className="picker-foot">
        {sizes.length > 1 ? (
          <select
            className="colony-select"
            aria-label={t('board.picker.sizeOf', { name: w.name })}
            title={t('board.picker.sizeHint')}
            value={chosen}
            onChange={(e) => setChosen(Number(e.target.value))}
          >
            {sizes.map((s, i) => (
              <option key={`${s.w}x${s.h}`} value={i}>
                {s.w}×{s.h}
              </option>
            ))}
          </select>
        ) : (
          <small className="colony-muted" title={t('board.picker.sizeHint')}>
            {size.w}×{size.h}
          </small>
        )}
        <colony-button
          size="sm"
          label={t('board.picker.addSize', { name: w.name, w: size.w, h: size.h })}
          onClick={() => onPick(w, size)}
        >
          {t('board.add')}
        </colony-button>
      </div>
    </li>
  );
}
