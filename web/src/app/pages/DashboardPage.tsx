import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Responsive, useContainerWidth, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import { useMe } from '../auth.js';
import './dashboard.css';

/**
 * Breakpoints and columns per ARCHITECTURE §7: desktop ≥1200, tablet ≥768, phone below.
 * Phase 1 shows the default board's empty grid; boards, items and saved layouts arrive in
 * Phase 3, and the first widgets (Apps, Essentials) in Phase 4.
 */
export const BREAKPOINTS = { lg: 1200, md: 768, sm: 0 } as const;
export const COLS = { lg: 12, md: 8, sm: 4 } as const;
export const ROW_HEIGHT = 80;

export function DashboardPage() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const [editing, setEditing] = useState(false);
  const { width, containerRef, mounted } = useContainerWidth();
  const [layouts, setLayouts] = useState<Partial<Record<keyof typeof COLS, Layout>>>({});

  return (
    <main className={`board colony-board ${editing ? 'is-editing' : ''}`}>
      <div className="board-header">
        <h1 className="colony-board-title">{t('board.defaultName')}</h1>
        {isAdmin ? (
          <colony-button
            variant={editing ? 'primary' : 'ghost'}
            size="sm"
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            <colony-icon name={editing ? 'check' : 'edit'} size={14}></colony-icon>
            {editing ? t('board.doneEditing') : t('board.edit')}
          </colony-button>
        ) : null}
      </div>
      <div ref={containerRef} className="board-grid">
        {mounted ? (
          <Responsive
            width={width}
            breakpoints={BREAKPOINTS}
            cols={COLS}
            rowHeight={ROW_HEIGHT}
            margin={[12, 12]}
            containerPadding={[0, 0]}
            layouts={layouts}
            dragConfig={{ enabled: editing }}
            resizeConfig={{ enabled: editing }}
            onLayoutChange={(_l, all) => setLayouts(all)}
          >
            {[]}
          </Responsive>
        ) : null}
        <div className="board-empty">
          <colony-icon name="layout" size={28}></colony-icon>
          <h2>{t('board.emptyTitle')}</h2>
          <p className="colony-muted">{t(editing ? 'board.emptyEditing' : 'board.emptyIntro')}</p>
        </div>
      </div>
    </main>
  );
}
