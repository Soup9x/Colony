import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { get } from '../api.js';
import { useMe } from '../auth.js';
import { boardsApi } from '../board/moduleContext.js';
import { loadFrontend, runAction } from '../board/modules.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import { useFormat } from '../useFormat.js';

export interface PageInfo {
  key: string;
  moduleId: string;
  id: string;
  title: string;
  element: string;
  script: string;
  nav?: boolean;
  icon?: string;
}

export const usePages = () =>
  useQuery({
    queryKey: ['pages'],
    queryFn: () => get<{ items: PageInfo[] }>('/pages'),
    staleTime: 60_000,
  });

/**
 * `/m/:module/:page`: a module's full page (manifest.pages). The shell loads the module's
 * frontend, creates the page element and gives it `context`: format, t, navigate, and for
 * admins `runAction` and `boards` (list boards, add items). Viewers get `readOnly: true`.
 */
export function ModuleRoutePage() {
  const { t, i18n } = useTranslation();
  const { moduleId = '', pageId = '' } = useParams();
  const pages = usePages();
  const page = pages.data?.items.find((p) => p.moduleId === moduleId && p.id === pageId);
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const format = useFormat();
  const navigate = useNavigate();
  const host = useRef<HTMLDivElement>(null);
  const [el, setEl] = useState<(HTMLElement & Record<string, unknown>) | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!page) return;
    let gone = false;
    setError(null);
    loadFrontend(page.moduleId, page.script).then(
      () => {
        if (gone || !host.current) return;
        if (!customElements.get(page.element)) {
          setError(t('board.widget.notDefined', { element: page.element }));
          return;
        }
        const created = document.createElement(page.element) as HTMLElement &
          Record<string, unknown>;
        host.current.replaceChildren(created);
        setEl(created);
      },
      (err: unknown) => !gone && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      gone = true;
      host.current?.replaceChildren();
      setEl(null);
    };
  }, [page, t]);

  const context = useMemo(
    () => ({
      format,
      t: (key: string, vars: Record<string, unknown> = {}) => i18n.t(key, vars),
      navigate: (to: string) => void navigate(to),
      readOnly: !isAdmin,
      ...(isAdmin ? { runAction, boards: boardsApi } : {}),
    }),
    [format, i18n, navigate, isAdmin],
  );
  useEffect(() => {
    if (el) el.context = context;
  }, [el, context]);

  useEffect(() => {
    if (page) document.title = `${page.title} · Colony`;
  }, [page]);

  if (!page) {
    return pages.isPending ? (
      <FullPageMessage loading />
    ) : (
      <FullPageMessage error={new Error(t('modulePage.notFound'))} />
    );
  }
  return (
    <main className="module-page" data-page={page.key}>
      {error ? (
        <p className="error-note" role="alert">
          {t('board.widget.loadFailed')} <small>{error}</small>
        </p>
      ) : null}
      <div ref={host} className="module-page-host" />
    </main>
  );
}
