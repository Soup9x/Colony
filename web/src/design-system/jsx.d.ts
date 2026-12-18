/** Lets React (TSX) use the <colony-*> elements with typed attributes. */
import type { DetailedHTMLProps, HTMLAttributes } from 'react';
import type { ChartData } from './components/chart.js';
import type { TableColumn, TableRow } from './components/table.js';

type Status = 'up' | 'degraded' | 'down' | 'unknown';
type El<P = object> = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & P;
type Flag = boolean | undefined;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'colony-status': El<{
        state?: Status;
        reason?: string;
        label?: string;
        variant?: 'dot' | 'pill';
        stale?: Flag;
      }>;
      'colony-badge': El<{ tone?: 'neutral' | 'accent' | Status }>;
      'colony-card': El<{
        heading?: string;
        status?: Status;
        'status-reason'?: string;
        variant?: 'solid' | 'transparent';
        borderless?: Flag;
        padding?: 'none';
      }>;
      'colony-tile': El<{
        label?: string;
        icon?: string;
        href?: string;
        target?: string;
        status?: Status;
        'status-reason'?: string;
        description?: string;
      }>;
      'colony-stat': El<{
        label?: string;
        value?: string | number;
        unit?: string;
        hint?: string;
        status?: Status;
        stale?: Flag;
        decimals?: number;
      }>;
      'colony-meter': El<{
        label?: string;
        value?: number;
        max?: number;
        unit?: string;
        warn?: number;
        crit?: number;
        stale?: Flag;
      }>;
      'colony-table': El<{
        columns?: TableColumn[];
        rows?: TableRow[];
        empty?: string;
        dense?: Flag;
      }>;
      'colony-chart': El<{ data?: ChartData; height?: number }>;
      'colony-modal': El<{
        heading?: string;
        open?: Flag;
        width?: string;
        'oncolony-close'?: (e: Event) => void;
      }>;
      'colony-button': El<{
        variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
        size?: 'sm' | 'md';
        type?: 'submit' | 'button';
        label?: string;
        disabled?: Flag;
        loading?: Flag;
      }>;
      'colony-icon': El<{ name?: string; src?: string; size?: number; label?: string }>;
    }
  }
}
