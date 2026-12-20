import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChartData } from '../../design-system/index.js';
import { ICONS } from '../../design-system/components/icon.js';
import { getTheme, setTheme, type ThemeName } from '../theme.js';
import './design-page.css';

/** Living showcase of every design-system component, in the current theme. */
export function DesignPage() {
  const { t } = useTranslation();
  const [theme, setThemeState] = useState<ThemeName>(getTheme());
  const [modal, setModal] = useState(false);
  const [cpu, setCpu] = useState(42);

  const chart = useMemo<ChartData>(() => {
    const now = Math.floor(Date.now() / 1000);
    const x = Array.from({ length: 60 }, (_, i) => now - (59 - i) * 60);
    const wave = (phase: number, base: number) =>
      x.map((_, i) => Math.round(base + 18 * Math.sin(i / 7 + phase)));
    return {
      x,
      series: [
        { label: 'CPU', values: wave(0, 40), unit: '%' },
        { label: 'Memory', values: wave(2, 60), unit: '%' },
      ],
    };
  }, []);

  const pick = (next: ThemeName) => {
    setTheme(next);
    setThemeState(next);
  };

  return (
    <main className="design-page">
      <header className="colony-row">
        <div style={{ flex: 1 }}>
          <h1>{t('design.title')}</h1>
          <p className="colony-muted">{t('design.intro')}</p>
        </div>
        <span className="colony-muted">{t('design.theme')}</span>
        <colony-button
          variant={theme === 'dark' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => pick('dark')}
        >
          <colony-icon name="moon" size={14}></colony-icon>
          {t('design.dark')}
        </colony-button>
        <colony-button
          variant={theme === 'light' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => pick('light')}
        >
          <colony-icon name="sun" size={14}></colony-icon>
          {t('design.light')}
        </colony-button>
      </header>

      <section>
        <h2>{t('design.status')}</h2>
        <div className="colony-row">
          <colony-status state="up" label="Up"></colony-status>
          <colony-status state="degraded" label="Degraded" reason="High latency"></colony-status>
          <colony-status state="down" label="Down" reason="No response"></colony-status>
          <colony-status state="unknown" label="Unknown"></colony-status>
          <colony-status state="up" label="Stale" stale></colony-status>
          <colony-status state="up" variant="pill" label="Healthy"></colony-status>
          <colony-status state="down" variant="pill" label="1 problem"></colony-status>
        </div>
      </section>

      <section>
        <h2>{t('design.badges')}</h2>
        <div className="colony-row">
          <colony-badge>neutral</colony-badge>
          <colony-badge tone="accent">accent</colony-badge>
          <colony-badge tone="up">running</colony-badge>
          <colony-badge tone="degraded">restarting</colony-badge>
          <colony-badge tone="down">exited</colony-badge>
        </div>
      </section>

      <section>
        <h2>{t('design.buttons')}</h2>
        <div className="colony-row">
          <colony-button variant="primary">Primary</colony-button>
          <colony-button>Secondary</colony-button>
          <colony-button variant="ghost">Ghost</colony-button>
          <colony-button variant="danger">Restart</colony-button>
          <colony-button variant="primary" loading>
            Saving
          </colony-button>
          <colony-button disabled>Disabled</colony-button>
          <colony-button size="sm">
            <colony-icon name="plus" size={14}></colony-icon>Small
          </colony-button>
        </div>
      </section>

      <section>
        <h2>{t('design.cards')}</h2>
        <div className="design-grid">
          <colony-tile label="Sonarr" status="up" href="#" icon="/favicon.svg"></colony-tile>
          <colony-tile
            label="Plex"
            status="degraded"
            status-reason="Transcoding queue"
            href="#"
            icon="/favicon.svg"
          ></colony-tile>
          <colony-tile
            label="Pi-hole"
            status="down"
            description="dns"
            icon="/favicon.svg"
          ></colony-tile>
          <colony-card heading="media-01" status="up">
            <colony-stat
              label="Containers"
              value={24}
              unit="running"
              hint="2 stopped"
            ></colony-stat>
          </colony-card>
          <colony-card heading="Transparent card" variant="transparent">
            <p className="colony-muted" style={{ margin: 0 }}>
              Lets the board background show through.
            </p>
          </colony-card>
        </div>
      </section>

      <section>
        <h2>{t('design.stats')}</h2>
        <div className="design-grid">
          <colony-card>
            <colony-stat
              label="CPU"
              value={cpu}
              unit="%"
              status={cpu > 90 ? 'down' : cpu > 75 ? 'degraded' : 'up'}
            ></colony-stat>
          </colony-card>
          <colony-card>
            <colony-stat label="Uptime" value="12d 4h" stale></colony-stat>
          </colony-card>
          <colony-card>
            <div className="colony-stack">
              <colony-meter label="CPU" value={cpu} unit="%" warn={75} crit={90}></colony-meter>
              <colony-meter label="Disk" value={81} unit="%" warn={75} crit={90}></colony-meter>
              <colony-button size="sm" onClick={() => setCpu(Math.round(Math.random() * 100))}>
                <colony-icon name="refresh" size={14}></colony-icon>Randomize
              </colony-button>
            </div>
          </colony-card>
        </div>
      </section>

      <section>
        <h2>{t('design.table')}</h2>
        <colony-card padding="none">
          <colony-table
            columns={[
              { key: 'name', label: 'Name' },
              { key: 'image', label: 'Image' },
              { key: 'cpu', label: 'CPU', align: 'end' },
            ]}
            rows={[
              { name: 'sonarr', image: 'linuxserver/sonarr', cpu: '1.2%' },
              { name: 'radarr', image: 'linuxserver/radarr', cpu: '0.8%' },
              { name: 'plex', image: 'plexinc/pms-docker', cpu: '14.0%' },
            ]}
          ></colony-table>
        </colony-card>
      </section>

      <section>
        <h2>{t('design.chart')}</h2>
        <colony-card heading="Host load">
          <colony-chart data={chart} height={180}></colony-chart>
        </colony-card>
      </section>

      <section>
        <h2>{t('design.inputs')}</h2>
        <form className="colony-stack design-form" onSubmit={(e) => e.preventDefault()}>
          <div className="colony-field">
            <label htmlFor="d-name">Name</label>
            <input id="d-name" className="colony-input" placeholder="media-01" />
            <span className="colony-hint">Shown on device cards.</span>
          </div>
          <div className="colony-field">
            <label htmlFor="d-tz">Time zone</label>
            <select id="d-tz" className="colony-select">
              <option>Europe/Berlin</option>
              <option>America/New_York</option>
            </select>
          </div>
          <div className="colony-field">
            <label htmlFor="d-code">Setup code</label>
            <input
              id="d-code"
              className="colony-input colony-code-input"
              aria-invalid="true"
              defaultValue="ABCD-EFGH"
            />
            <span className="colony-error">That setup code is not right.</span>
          </div>
        </form>
      </section>

      <section>
        <h2>{t('design.modal')}</h2>
        <colony-button onClick={() => setModal(true)}>{t('design.openModal')}</colony-button>
        <colony-modal
          heading="Restart sonarr?"
          open={modal || undefined}
          oncolony-close={() => setModal(false)}
        >
          <p style={{ margin: 0 }}>The container will be unavailable for a few seconds.</p>
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => setModal(false)}>
              Cancel
            </colony-button>
            <colony-button variant="danger" onClick={() => setModal(false)}>
              Restart
            </colony-button>
          </div>
        </colony-modal>
      </section>

      <section>
        <h2>{t('design.icons')}</h2>
        <div className="design-icons">
          {Object.keys(ICONS).map((name) => (
            <span key={name} title={name}>
              <colony-icon name={name} size={20}></colony-icon>
              <small>{name}</small>
            </span>
          ))}
        </div>
      </section>
    </main>
  );
}
