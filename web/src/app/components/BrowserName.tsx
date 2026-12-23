import { useTranslation } from 'react-i18next';
import { browserName } from '../browserName.js';

/** "Firefox on Windows", with the whole User-Agent as the tooltip. */
export function BrowserName({ userAgent }: { userAgent: string | null }) {
  const { t } = useTranslation();
  const { browser, system } = browserName(userAgent);
  const text =
    browser && system ? t('signIns.browserOn', { browser, system }) : (browser ?? system);
  return <span title={userAgent ?? undefined}>{text ?? t('signIns.unknownBrowser')}</span>;
}
