import { defineModule, type Status, type WidgetContext } from '@colony/sdk';
import {
  connOf,
  fetchKiosk,
  forget,
  PitwallError,
  readKiosk,
  type Kiosk,
  type Row,
} from './pitwall.ts';

/**
 * Pitwall: the race weekend and the championship, from the owner's own Formula 1 server. It is only
 * asked while a board shows a widget, apart from the core's own check of the integration.
 */

export type WeekendData = Pick<Kiosk, 'event' | 'next' | 'sessions' | 'tires' | 'penalties'>;

export interface StandingsData {
  held: string | null;
  /** "After round 3", with the season in front when it isn't the one now going. */
  after: string | null;
  /** Null when the widget doesn't show them. */
  drivers: Row[] | null;
  teams: Row[] | null;
}

const weekendOf = ({ event, next, sessions, tires, penalties }: Kiosk): WeekendData => ({
  event,
  next,
  sessions,
  tires,
  penalties,
});

function standingsOf(k: Kiosk, options: Record<string, unknown>): StandingsData {
  // Before the first race of a season Pitwall still has the last one's standings: a round that is
  // yet to come on this year's calendar can only be last year's.
  const old = k.round !== null && k.event !== null && k.round > k.event.round;
  return {
    held: k.held,
    after:
      k.round === null
        ? null
        : old
          ? `${k.event!.season - 1} season, after round ${k.round}`
          : `After round ${k.round}`,
    drivers: options.show === 'teams' ? null : k.drivers,
    teams:
      options.show === 'drivers'
        ? null
        : k.teams.map((t) => ({
            ...t,
            // Pitwall only marks drivers here; its dashboard marks their teams too.
            followed: t.followed || k.drivers.some((d) => d.followed && d.team === t.name),
          })),
  };
}

function boundTo(ctx: WidgetContext) {
  const i = ctx.integration;
  if (!i) throw new PitwallError('Choose a Pitwall integration for this widget.');
  return connOf(i.config, i.secrets);
}

export default defineModule({
  onEnable: () => forget(),
  onDisable: () => forget(),

  integrations: {
    server: {
      async test(config, secrets, { sdk }): Promise<Status> {
        try {
          const { next, held } = await fetchKiosk(sdk, connOf(config, secrets));
          return {
            state: 'up',
            reason: [
              next
                ? `Next: ${next.session}, ${next.event}.`
                : 'Connected. No sessions are scheduled.',
              held && `Spoiler mode holds back ${held}.`,
            ]
              .filter(Boolean)
              .join(' '),
          };
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  },

  widgets: {
    weekend: async (_options, ctx) => weekendOf(await readKiosk(ctx.sdk, boundTo(ctx))),
    standings: async (options, ctx) => standingsOf(await readKiosk(ctx.sdk, boundTo(ctx)), options),
  },

  mock: {
    widgets: {
      weekend: () => weekendOf(sample()),
      standings: (options) => standingsOf(sample(), options ?? {}),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function sample(): Kiosk {
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const row = (
    pos: number,
    code: string,
    name: string,
    team: string | null,
    color: string,
    points: number,
    change = 0,
    followed = false,
  ): Row => ({ pos, code, name, team, color, points, gap: 0, change, followed });
  const gaps = (rows: Row[]) => rows.map((r) => ({ ...r, gap: rows[0]!.points - r.points }));
  return {
    held: null,
    next: {
      event: 'Harbor Grand Prix',
      session: 'Qualifying',
      start: at(3.4),
      forecast: { icon: '🌦️', celsius: 19, rain: 45 },
    },
    event: { name: 'Harbor Grand Prix', season: 2027, round: 6, place: 'Port City', sprint: false },
    sessions: [
      {
        label: 'FP1',
        state: 'done',
        start: at(-24),
        weather: { icon: '☀️', celsius: 22, rain: 5 },
      },
      {
        label: 'FP2',
        state: 'done',
        start: at(-20),
        weather: { icon: '⛅', celsius: 21, rain: 10 },
      },
      {
        label: 'FP3',
        state: 'done',
        start: at(-0.6),
        weather: { icon: '⛅', celsius: 20, rain: 20 },
      },
      {
        label: 'Quali',
        state: 'next',
        start: at(3.4),
        weather: { icon: '🌦️', celsius: 19, rain: 45 },
      },
      {
        label: 'Race',
        state: 'later',
        start: at(26.4),
        weather: { icon: '☀️', celsius: 23, rain: 10 },
      },
    ],
    tires: { hard: 'C3', medium: 'C4', soft: 'C5' },
    penalties: [{ driver: 'Robin Vale', text: '5-place grid penalty' }],
    round: 5,
    drivers: gaps([
      row(1, 'VAL', 'Robin Vale', 'Northwind', '#2f7de1', 112, 0, true),
      row(2, 'OKA', 'Sasha Oka', 'Ember', '#ef7d00', 104, 1),
      row(3, 'LIN', 'Kit Lindqvist', 'Ember', '#ef7d00', 97, -1),
      row(4, 'MOR', 'Jules Moreau', 'Scarlatti', '#d8232a', 81),
      row(5, 'ADE', 'Noor Adeyemi', 'Silverline', '#27c4b5', 66, 2, true),
      row(6, 'HART', 'Alex Hart', 'Scarlatti', '#d8232a', 60, -1),
      row(7, 'PRI', 'Sam Prieto', 'Silverline', '#27c4b5', 41, -1),
      row(8, 'KOV', 'Quinn Kovac', 'Northwind', '#2f7de1', 30),
      row(9, 'TAN', 'Charlie Tan', 'Evergreen', '#1f8f5f', 18),
      row(10, 'BEL', 'Morgan Bell', 'Evergreen', '#1f8f5f', 9),
    ]),
    teams: gaps([
      row(1, 'EMB', 'Ember', null, '#ef7d00', 201),
      row(2, 'NOR', 'Northwind', null, '#2f7de1', 142, 1, true),
      row(3, 'SCA', 'Scarlatti', null, '#d8232a', 141, -1),
      row(4, 'SIL', 'Silverline', null, '#27c4b5', 107, 0, true),
      row(5, 'EVE', 'Evergreen', null, '#1f8f5f', 27),
    ]),
  };
}
