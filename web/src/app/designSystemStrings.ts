import type { i18n as I18n } from 'i18next';
import { setStrings, STATUS_STATES, type DesignSystemStrings } from '../design-system/index.js';

/** The design system's own words (close, stale, empty states, status names), translated. */
export function designSystemStrings(t: I18n['t']): DesignSystemStrings {
  return {
    close: t('common.close'),
    stale: t('designSystem.stale'),
    noData: t('designSystem.noData'),
    empty: t('designSystem.empty'),
    status: Object.fromEntries(
      STATUS_STATES.map((s) => [s, t(`status.${s}`)]),
    ) as DesignSystemStrings['status'],
  };
}

/** Give the components the app's translations, now and whenever the language changes. */
export function translateDesignSystem(i18n: I18n) {
  const apply = () => setStrings(designSystemStrings(i18n.t.bind(i18n)));
  apply();
  i18n.on('languageChanged', apply);
  i18n.on('loaded', apply);
}
