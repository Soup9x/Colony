import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { get } from '../api.js';
import { setAppearance, type Appearance } from '../theme.js';

/**
 * Loads the global appearance (themes, mode, custom CSS) for every page, signed in or not,
 * and applies it. Open pages refetch it when it changes (LiveBridge, topic `appearance`).
 */
export function AppearanceBridge() {
  const q = useQuery({
    queryKey: ['appearance'],
    queryFn: () => get<Appearance>('/appearance'),
    staleTime: Infinity,
  });
  useEffect(() => {
    if (q.data) setAppearance(q.data);
  }, [q.data]);
  return null;
}
