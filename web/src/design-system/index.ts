/**
 * Colony design system. Importing this registers every <colony-*> element once.
 * Tokens: ./tokens.css. Components are documented in docs/THEMING.md and shown on /design.
 */
import { ColonyBadge } from './components/badge.js';
import { define } from './components/base.js';
import { ColonyButton } from './components/button.js';
import { ColonyCard } from './components/card.js';
import { ColonyChart } from './components/chart.js';
import { ColonyIcon } from './components/icon.js';
import { ColonyMeter } from './components/meter.js';
import { ColonyModal } from './components/modal.js';
import { ColonyStat } from './components/stat.js';
import { ColonyStatus } from './components/status.js';
import { ColonyTable } from './components/table.js';
import { ColonyTile } from './components/tile.js';

export * from './components/base.js';
export type { ChartData, ChartSeries } from './components/chart.js';
export type { TableColumn, TableRow } from './components/table.js';

export const COMPONENTS = {
  'colony-status': ColonyStatus,
  'colony-badge': ColonyBadge,
  'colony-card': ColonyCard,
  'colony-tile': ColonyTile,
  'colony-stat': ColonyStat,
  'colony-meter': ColonyMeter,
  'colony-table': ColonyTable,
  'colony-chart': ColonyChart,
  'colony-modal': ColonyModal,
  'colony-button': ColonyButton,
  'colony-icon': ColonyIcon,
} as const;

export function registerDesignSystem() {
  for (const [name, ctor] of Object.entries(COMPONENTS)) define(name, ctor);
}
