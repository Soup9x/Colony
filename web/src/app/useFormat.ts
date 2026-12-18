import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useMemo } from 'react';
import { createFormat, DEFAULT_FORMAT_PREFS, type FormatPrefs } from '@colony/sdk/format';
import { get, type Settings } from './api.js';

/** Signed out (kiosk) there's no GET /settings: the page provides the preferences. */
export const FormatPrefsContext = createContext<FormatPrefs | null>(null);

/** Dates, sizes and units in the user's preferences (the same formatter modules get). */
export function useFormat() {
  const given = useContext(FormatPrefsContext);
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => get<Settings>('/settings'),
    enabled: !given,
  });
  const prefs = given ?? settings.data;
  return useMemo(() => createFormat(prefs ?? DEFAULT_FORMAT_PREFS), [prefs]);
}
