import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ICONS } from '../../../design-system/components/icon.js';
import type { Integration, IntegrationType, WidgetType } from '../../api.js';
import { bindingTypes } from '../../board/dialogs.js';
import { moduleIcon, widgetIcon } from '../../board/widgetIcons.js';
import { IconImg } from '../../icons/IconPicker.js';
import { iconSrc } from '../../icons/icons.js';
import '../dashboard.css';

/** Icon-library logos for the official modules' integrations; their manifests name a glyph. */
export const LOGOS: Record<string, string> = {
  'media.jellyfin': 'di:jellyfin.svg',
  'media.overseerr': 'di:overseerr.svg',
  'media.plex': 'di:plex.svg',
  'media.prowlarr': 'di:prowlarr.svg',
  'media.qbittorrent': 'di:qbittorrent.svg',
  'media.radarr': 'di:radarr.svg',
  'media.sonarr': 'di:sonarr.svg',
  'media.tautulli': 'di:tautulli.svg',
  'media.tracearr': 'di:tracearr.svg',
};

/** A type's logo; its glyph (or its module's) without one, or while the library can't be reached. */
export function IntegrationLogo({ type, size }: { type: IntegrationType; size: number }) {
  const glyph = type.icon && type.icon in ICONS ? type.icon : moduleIcon(type.moduleId);
  return (
    <span className="integration-logo">
      <IconImg
        icon={iconSrc(type.icon) ? type.icon : LOGOS[type.key]}
        size={size}
        fallback={<colony-icon name={glyph} size={size - 4}></colony-icon>}
      />
    </span>
  );
}

export interface IntegrationCard {
  type: IntegrationType;
  /** Widgets that can use it; the ones that take any integration come last. */
  widgets: WidgetType[];
  connected: number;
  down: number;
  unchecked: number;
}

/** One card per type, by name; with a search, those whose name or widgets match. */
export function integrationCards(
  types: IntegrationType[],
  widgets: WidgetType[],
  integrations: Integration[],
  query: string,
): IntegrationCard[] {
  const needle = query.trim().toLowerCase();
  return types
    .map((type) => {
      const own = integrations.filter((x) => x.type === type.key);
      const connected = own.filter((x) => ['up', 'degraded'].includes(x.status.state)).length;
      const down = own.filter((x) => x.status.state === 'down').length;
      return {
        type,
        widgets: [
          ...widgets.filter((w) => bindingTypes(w).includes(type.key)),
          ...widgets.filter((w) => bindingTypes(w).includes('*')),
        ],
        connected,
        down,
        unchecked: own.length - connected - down,
      };
    })
    .filter((c) =>
      [c.type.name, ...c.widgets.map((w) => w.name)].some((s) => s.toLowerCase().includes(needle)),
    )
    .sort((a, b) => a.type.name.localeCompare(b.type.name));
}

/** First step of adding an integration: which service, with what it's good for. */
export function IntegrationPicker({
  types,
  widgets,
  integrations,
  onPick,
  onClose,
}: {
  types: IntegrationType[];
  widgets: WidgetType[];
  integrations: Integration[];
  onPick: (type: IntegrationType) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const cards = useMemo(
    () => integrationCards(types, widgets, integrations, q),
    [types, widgets, integrations, q],
  );
  return (
    <colony-modal open heading={t('integrations.addTitle')} width="1200px" oncolony-close={onClose}>
      <div className="picker">
        <input
          className="picker-search"
          type="search"
          autoFocus
          aria-label={t('integrations.picker.search')}
          placeholder={t('integrations.picker.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="picker-results">
          <ul className="integration-grid">
            {cards.map((c) => (
              <li key={c.type.key}>
                <Card card={c} onPick={() => onPick(c.type)} />
              </li>
            ))}
          </ul>
          {cards.length === 0 ? (
            <p className="colony-muted" role="status">
              {t('integrations.picker.noMatch')}
            </p>
          ) : null}
        </div>
      </div>
    </colony-modal>
  );
}

function Card({ card: c, onPick }: { card: IntegrationCard; onPick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="integration-card" data-type={c.type.key} onClick={onPick}>
      <span className="integration-card-head">
        <IntegrationLogo type={c.type} size={26} />
        <strong title={c.type.name}>{c.type.name}</strong>
      </span>
      <span className="integration-card-body">
        <small className="colony-muted">
          {t(c.widgets.length ? 'integrations.picker.widgets' : 'integrations.picker.noWidgets')}
        </small>
        <span className="integration-chips">
          {c.widgets.map((w) => (
            <span key={w.key} className="integration-chip" title={w.description}>
              <colony-icon name={widgetIcon(w)} size={12}></colony-icon>
              <span>{w.name}</span>
            </span>
          ))}
        </span>
      </span>
      {c.connected + c.down + c.unchecked ? (
        <span className="integration-card-foot">
          {c.connected ? (
            <colony-badge tone="up">
              {t('integrations.picker.connected', { count: c.connected })}
            </colony-badge>
          ) : null}
          {c.down ? (
            <colony-badge tone="down">
              {t('integrations.picker.down', { count: c.down })}
            </colony-badge>
          ) : null}
          {c.unchecked ? (
            <colony-badge tone="unknown">
              {t('integrations.picker.unchecked', { count: c.unchecked })}
            </colony-badge>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
