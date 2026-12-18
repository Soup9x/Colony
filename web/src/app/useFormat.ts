import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { createFormat, DEFAULT_FORMAT_PREFS } from '@colony/sdk/format';
import { get, type Settings } from './api.js';

/** Dates, sizes and units in the user's preferences (the same formatter modules get). */
export function useFormat() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  return useMemo(() => createFormat(settings.data ?? DEFAULT_FORMAT_PREFS), [settings.data]);
}
