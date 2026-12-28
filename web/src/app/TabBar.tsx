import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, matchPath, useLocation } from 'react-router';
import type { NavItem } from './TopNav.js';
import { useDropdown } from './useDropdown.js';

/** The same width as in app.css. */
const PHONE = '(max-width: 640px)';
/** Places in the bar. One more page than this, and the last place is "More". */
const PLACES = 5;

const subscribe = (fn: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener('change', fn);
  return () => query?.removeEventListener('change', fn);
};

/** Is the window as narrow as a phone? */
export const usePhone = () =>
  useSyncExternalStore(subscribe, () => window.matchMedia?.(PHONE).matches ?? false);

/** Phones: the main pages along the bottom, within reach of a thumb, instead of in the top bar. */
export function TabBar({ items }: { items: NavItem[] }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { open, setOpen, button, onKeyDown } = useDropdown('.tabbar-more, .tabbar-list');
  const shown = items.length > PLACES ? items.slice(0, PLACES - 1) : items;
  const rest = items.slice(shown.length);
  const restActive = rest.some((i) => matchPath({ path: i.to, end: i.end ?? false }, pathname));

  const link = (item: NavItem) => (
    <NavLink key={item.to} to={item.to} end={item.end}>
      <colony-icon name={item.icon} size={20}></colony-icon>
      <span>{item.label}</span>
    </NavLink>
  );

  return (
    <nav className="tabbar colony-tabbar" aria-label={t('nav.main')} onKeyDown={onKeyDown}>
      {shown.map(link)}
      {rest.length ? (
        <button
          ref={button}
          type="button"
          className={restActive ? 'tabbar-more active' : 'tabbar-more'}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <colony-icon name="more" size={20}></colony-icon>
          <span>{t('nav.more')}</span>
        </button>
      ) : null}
      {open && rest.length ? (
        // Also closes when the page you're on is chosen.
        <div className="nav-list tabbar-list" onClick={() => setOpen(false)}>
          {rest.map(link)}
        </div>
      ) : null}
    </nav>
  );
}
