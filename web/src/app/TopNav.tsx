import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, matchPath, useLocation } from 'react-router';
import { fitCount } from './fitCount.js';

export interface NavItem {
  to: string;
  label: string;
  icon: string;
  /** Only the exact address counts as this page. */
  end?: boolean;
}

/** The top bar's tabs. Those that don't fit the window are under a "More" button. */
export function TopNav({ items }: { items: NavItem[] }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState(items.length);
  const [open, setOpen] = useState(false);
  const rest = items.slice(fit);
  const tabs = items.map((i) => i.to).join(' ');

  // Tabs under "More" stay in the row, invisible, so their widths can be measured. Watching the
  // tabs too catches fonts that load late, new labels and the icons-only layout of phones.
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const links = [...el.querySelectorAll<HTMLElement>(':scope > a')];
    const measure = () => {
      const width = (e: Element | null) => e?.getBoundingClientRect().width ?? 0;
      if (!width(el)) return; // hidden: a full screen board
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      setFit(fitCount(links.map(width), gap, width(el), width(button.current)));
    };
    measure();
    const seen = new ResizeObserver(measure);
    for (const e of [el, button.current, ...links]) if (e) seen.observe(e);
    return () => seen.disconnect();
  }, [tabs]);

  useEffect(() => setOpen(false), [pathname, fit]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!(e.target as Element).closest?.('.topnav-more, .topnav-list')) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, [open]);

  const link = (item: NavItem, hidden = false) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.end}
      title={item.label}
      className={({ isActive }) =>
        [isActive && 'active', hidden && 'is-out'].filter(Boolean).join(' ')
      }
    >
      <colony-icon name={item.icon} size={16}></colony-icon>
      <span>{item.label}</span>
    </NavLink>
  );
  const restActive = rest.some((i) => matchPath({ path: i.to, end: i.end ?? false }, pathname));

  return (
    <nav
      className="topnav"
      aria-label={t('nav.main')}
      ref={nav}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
    >
      {items.map((item, i) => link(item, i >= fit))}
      <button
        ref={button}
        type="button"
        className={['topnav-more', restActive && 'active', !rest.length && 'is-out']
          .filter(Boolean)
          .join(' ')}
        aria-label={t('nav.more')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <colony-icon name="more" size={16}></colony-icon>
        <span>{t('nav.more')}</span>
      </button>
      {open && rest.length ? (
        // Also closes when the tab of the page you're on is chosen.
        <div className="topnav-list" onClick={() => setOpen(false)}>
          {rest.map((item) => link(item))}
        </div>
      ) : null}
    </nav>
  );
}
