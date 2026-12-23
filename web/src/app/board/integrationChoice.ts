import type { QueryClient } from '@tanstack/react-query';
import { get, type Integration, type WidgetType } from '../api.js';
import { bindingTypes } from './dialogs.js';

export type IntegrationChoice = Pick<Integration, 'id' | 'name' | 'type'>;

/** The widget shows nothing until it's bound to an integration. */
export function needsIntegration(w: WidgetType): boolean {
  const accepts = bindingTypes(w);
  // "*" is an optional link (an app tile's status); a combining widget starts with all of them.
  return accepts.length > 0 && !accepts.includes('*') && !w.combinesIntegrations;
}

/**
 * The integration a newly added widget starts with: the first one of the type its manifest
 * lists first. Null when it needs none, or none is set up yet.
 */
export function defaultIntegration(w: WidgetType, choices: IntegrationChoice[]): number | null {
  if (!needsIntegration(w)) return null;
  for (const type of bindingTypes(w)) {
    const hit = choices.find((c) => c.type === type);
    if (hit) return hit.id;
  }
  return null;
}

/** `defaultIntegration` among what is set up now; null when that can't be read. */
export async function startingIntegration(qc: QueryClient, w: WidgetType): Promise<number | null> {
  if (!needsIntegration(w)) return null;
  try {
    const r = await qc.fetchQuery({
      queryKey: ['integration-choices'],
      queryFn: () => get<{ items: IntegrationChoice[] }>('/integration-choices'),
      staleTime: 0,
      retry: false,
    });
    return defaultIntegration(w, r.items);
  } catch {
    // The widget is still added; its settings can choose one.
    return null;
  }
}
