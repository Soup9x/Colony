import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export type ModuleGroup = {
  key: string;
  title: string;
  /** The rows, as `<li>` elements. A group without rows isn't shown. */
  rows: ReactNode[];
  /** Shown in the heading while the group is collapsed: what the hidden rows would have said. */
  hidden?: ReactNode;
};

const STORE = (list: string) => `colony-module-groups:${list}`;

function load(list: string): Record<string, boolean> {
  try {
    return (JSON.parse(localStorage.getItem(STORE(list)) ?? '{}') ?? {}) as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** A module list in groups that collapse. What is collapsed is remembered per browser. */
export function ModuleGroups({
  list,
  groups,
  showAll = false,
}: {
  list: string;
  groups: ModuleGroup[];
  /** Open every group, whatever was collapsed: a search must not hide what it found. */
  showAll?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [collapsed, setCollapsed] = useState(() => load(list));
  const save = (patch: Record<string, boolean>) => {
    const next = { ...collapsed, ...patch };
    setCollapsed(next);
    try {
      localStorage.setItem(STORE(list), JSON.stringify(next));
    } catch {
      // Storage is full or blocked: it still works until the page is reloaded.
    }
  };

  const shown = groups.filter((g) => g.rows.length);
  const anyOpen = shown.some((g) => !collapsed[g.key]);

  return (
    <div className="module-groups">
      {shown.length > 1 && !showAll ? (
        <colony-button
          size="sm"
          variant="ghost"
          className="module-groups-all"
          onClick={() => save(Object.fromEntries(shown.map((g) => [g.key, anyOpen])))}
        >
          {t(anyOpen ? 'admin.mod.group.collapseAll' : 'admin.mod.group.expandAll')}
        </colony-button>
      ) : null}
      {shown.map((g) => {
        const open = showAll || !collapsed[g.key];
        const label = (
          <>
            {g.title} <span className="colony-muted">({g.rows.length})</span>
          </>
        );
        return (
          <section key={g.key}>
            <div className="module-group-head">
              <h3>
                {showAll ? (
                  label
                ) : (
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={`${id}-${g.key}`}
                    onClick={() => save({ [g.key]: open })}
                  >
                    <colony-icon
                      name={open ? 'chevron-down' : 'chevron-right'}
                      size={14}
                    ></colony-icon>
                    <span>{label}</span>
                  </button>
                )}
              </h3>
              {open ? null : g.hidden}
            </div>
            <ul id={`${id}-${g.key}`} className="module-list" hidden={!open}>
              {g.rows}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
