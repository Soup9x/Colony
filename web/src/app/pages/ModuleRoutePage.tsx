import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { get } from '../api.js';
import { useMe } from '../auth.js';
import { boardsApi } from '../board/moduleContext.js';
import { loadFrontend, runAction, runUserAction } from '../board/modules.js';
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
  /** Admin-only tool: listed under Admin rather than in the top bar. */
  admin?: boolean;
  data?: { provider: string; intervalSec?: number };
}

export const usePages = () =>
  useQuery({
    queryKey: ['pages'],
    queryFn: () => get<{ items: PageInfo[] }>('/pages'),
    staleTime: 60_000,
  });

/**
 * `/m/:module/:page` (admin-only pages: `/admin/m/:module/:page`, inside Admin): a module's full page (manifest.pages). The shell loads the module's
 * frontend, creates the page element and gives it `context`: format, t, navigate, refresh, and
 * for admins `runAction` and `boards` (list boards, add items). Viewers get `readOnly: true`.
 * `runUserAction` runs the actions every signed-in user may run.
 * A page with `data` gets its provider's result as the element's `data`, refreshed every
 * `intervalSec`.
 */
export function ModuleRoutePage({ embedded = false }: { embedded?: boolean }) {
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
  const pageData = useQuery({
    queryKey: ['page-data', page?.key],
    queryFn: () => get<{ data: unknown }>(`/pages/${encodeURIComponent(page!.key)}/data`),
    enabled: Boolean(page?.data),
    refetchInterval: (page?.data?.intervalSec ?? 15) * 1000,
    retry: 1,
  });
  const refetchData = pageData.refetch;
  const pageKey = page?.key;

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
      refresh: () => void refetchData(),
      load: (params: Record<string, string>) =>
        get<{ data: unknown }>(
          `/pages/${encodeURIComponent(pageKey!)}/data?params=${encodeURIComponent(JSON.stringify(params))}`,
        ).then((r) => r.data),
      readOnly: !isAdmin,
      runUserAction,
      ...(isAdmin ? { runAction, boards: boardsApi } : {}),
    }),
    [format, i18n, navigate, isAdmin, refetchData, pageKey],
  );
  useEffect(() => {
    if (el) el.context = context;
  }, [el, context]);
  useEffect(() => {
    if (el && pageData.data) el.data = pageData.data.data;
  }, [el, pageData.data]);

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
  const Wrap = embedded ? 'div' : 'main';
  return (
    <Wrap className={embedded ? 'module-page-embedded' : 'module-page'} data-page={page.key}>
      {error ? (
        <p className="error-note" role="alert">
          {t('board.widget.loadFailed')} <small>{error}</small>
        </p>
      ) : null}
      {pageData.isError ? (
        <p className="error-note" role="alert">
          {t('modulePage.dataFailed')} <small>{pageData.error.message}</small>
        </p>
      ) : null}
      <div ref={host} className="module-page-host" />
    </Wrap>
  );
}
