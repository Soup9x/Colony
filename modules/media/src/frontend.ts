import type { ElementContext } from '@colony/sdk';
import type {
  AlertsData,
  CalendarData,
  Failure,
  HistoryData,
  IndexersData,
  LibraryData,
  PopularData,
  PopularKind,
  QueueData,
  RequestsData,
  StreamsData,
  TorrentsData,
  UpcomingData,
  WantedData,
  WantedItem,
} from './backend.ts';

/**
 * Media's widgets, drawn with design-system tokens. The colors besides the accent are the accent
 * turned around the color wheel, so they follow the theme; green, yellow and red mean a state.
 * text goes in through textContent. The shell draws the error and stale states around them.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --c1: var(--colony-color-accent);
    --c2: oklch(from var(--colony-color-accent) l c calc(h + 190));
    --c3: oklch(from var(--colony-color-accent) l c calc(h + 250));
    --c4: oklch(from var(--colony-color-accent) l c calc(h + 145)); }
  .c1 { --c: var(--c1); } .c2 { --c: var(--c2); } .c3 { --c: var(--c3); } .c4 { --c: var(--c4); }
  .up { --c: var(--colony-color-up); } .down { --c: var(--colony-color-down); }
  .degraded { --c: var(--colony-color-degraded); } .muted { --c: var(--colony-color-text-muted); }
  .frame { container-type: size; height: 100%; }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow: hidden; }
  .list { display: flex; flex-direction: column; gap: var(--colony-space-2); overflow-y: auto; min-height: 0; }
  .empty { color: var(--colony-color-text-muted); margin: 0; padding: var(--colony-space-3); }
  .summary { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
  .summary b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .summary .bad { color: var(--colony-color-down); }
  .item { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: none; }
  .line { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; }
  .title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .side { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .side.bad, .sub.bad { color: var(--colony-color-down); }
  .side.warn { color: var(--colony-color-degraded); }
  .side.good { color: var(--colony-color-up); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bar { height: 3px; border-radius: 2px; background: var(--colony-color-border); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--colony-color-accent); border-radius: 2px; }
  .bar.paused i { background: var(--colony-color-text-muted); }
  .bar.bad i { background: var(--colony-color-down); }
  .day { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; flex: none; }
  .fill { flex: 1; }
  .fail { color: var(--colony-color-down); font-size: var(--colony-text-xs); margin: 0; flex: none; }
  .art { flex: none; width: 36px; aspect-ratio: 2 / 3; border-radius: var(--colony-radius-sm); object-fit: cover;
    background: var(--colony-color-surface-raised); display: grid; place-items: center; color: var(--colony-color-text-faint); }
  .poster-row { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; flex: none; position: relative;
    padding: var(--colony-space-2); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; }
  .poster-row > .text { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .poster-row .sub, .poster-row .title { max-width: 100%; }
  .poster-row .title { flex: none; }
  .poster-row .bar { width: 100%; margin-top: 2px; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  button:focus-visible, select:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
  button:disabled { opacity: 0.35; cursor: default; }

  .tabs { display: flex; flex: none; border-bottom: 1px solid var(--colony-color-border); margin: 0 calc(var(--colony-space-3) * -1); }
  .tabs button { flex: 1; display: flex; align-items: center; justify-content: center; gap: var(--colony-space-2); min-width: 0;
    padding: var(--colony-space-2); color: var(--colony-color-text-muted); border-bottom: 2px solid transparent; white-space: nowrap; }
  .tabs button[aria-selected='true'] { color: var(--colony-color-text); border-bottom-color: var(--colony-color-accent); }

  .request .back { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.22; }
  .request > :not(.back) { position: relative; }
  .request .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px var(--colony-space-2); font-size: var(--colony-text-xs); }
  .request .right { flex: none; max-width: 45%; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
  .who { display: flex; align-items: center; gap: var(--colony-space-1); min-width: 0; max-width: 100%; font-size: var(--colony-text-xs); }
  .who span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .avatar { flex: none; width: 18px; height: 18px; border-radius: 50%; object-fit: cover; display: grid; place-items: center;
    background: var(--colony-color-surface-raised); font-size: 10px; text-transform: uppercase; }

  .cal-head { display: flex; align-items: center; gap: var(--colony-space-1); flex: none; }
  .cal-head h3 { flex: 1; margin: 0; text-align: center; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .cal-head button { display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--colony-radius-sm); }
  .cal-head button:hover:enabled { background: var(--colony-color-surface-raised); }
  .cal { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(7, 1fr); grid-template-rows: auto; grid-auto-rows: 1fr; }
  .cal .wd { text-align: center; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); padding-bottom: var(--colony-space-1); }
  .cal .d { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-height: 0; min-width: 0;
    line-height: 1.2; border: 1px solid transparent; border-radius: var(--colony-radius-sm); font-variant-numeric: tabular-nums; }
  .cal button.d:hover { background: var(--colony-color-surface-raised); }
  .cal .d.out { color: var(--colony-color-text-faint); }
  .cal .d.today { border-color: var(--colony-color-accent); }
  .dots { display: flex; gap: 3px; height: 5px; }
  .dot { flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--dot, var(--colony-color-text-muted)); }
  .dot.movie { --dot: var(--colony-color-accent); }
  .dot.episode { --dot: var(--colony-color-text); }
  .legend { display: flex; justify-content: center; gap: var(--colony-space-4); color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); flex: none; }
  .legend span { display: inline-flex; align-items: center; gap: var(--colony-space-1); }

  .month { container-type: size; height: 100%; }
  @container (max-height: 300px) { .legend { display: none; } .cal .d { gap: 1px; } .cal .dots { height: 4px; } .cal .dot { width: 4px; height: 4px; } }

  .torrents { container-type: inline-size; height: 100%; display: flex; flex-direction: column; }
  .torrents .fail { padding: var(--colony-space-1) var(--colony-space-3); }
  .scroll { flex: 1; min-height: 0; overflow: auto; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
  th { position: sticky; top: 0; z-index: 1; background: var(--colony-color-surface); text-align: start; color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); }
  th, td { padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  th:first-child, td:first-child { padding-inline-start: var(--colony-space-3); }
  .c-progress { width: 9.5em; } .c-eta { width: 5.5em; } .c-speed { width: 6.5em; } .c-ratio { width: 4.5em; }
  td .pg { display: flex; align-items: center; gap: var(--colony-space-2); }
  td .pg span { width: 2.8em; text-align: end; flex: none; }
  td .pg .bar { flex: 1; height: 4px; }
  td .dot { display: inline-block; width: 8px; height: 8px; margin-inline-end: var(--colony-space-2); }
  .s-downloading { --dot: var(--colony-color-accent); } .s-seeding { --dot: var(--colony-color-up); }
  .s-stalled { --dot: var(--colony-color-degraded); } .s-error { --dot: var(--colony-color-down); }
  .s-paused, .s-queued, .s-checking { --dot: var(--colony-color-unknown); }
  .bar.state i { background: var(--dot); }
  @container (max-width: 620px) { .c-speed, .c-ratio { display: none; } }
  @container (max-width: 380px) { .c-eta { display: none; } .c-progress { width: 7em; } }
  .foot { flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4);
    padding: var(--colony-space-1) var(--colony-space-3); border-top: 1px solid var(--colony-color-border);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  .foot select { font: inherit; color: var(--colony-color-text); background: var(--colony-color-surface-raised);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius-sm); padding: 2px var(--colony-space-1); }
  .foot b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }

  .tabs.icons { container-type: inline-size; }
  @container (max-width: 340px) { .tabs.icons button span { display: none; } }
  .rank { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; flex: none; }
  .rank .item { flex: 1; }
  .rank .place { flex: none; width: 1.4em; text-align: center; font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-faint); font-variant-numeric: tabular-nums; }
  .rank.first .place { color: var(--colony-color-accent); }
  .rank .bar { margin-top: 2px; }
  .rank:not(.first) .bar i { opacity: 0.55; }
  .avatar.big { width: 32px; height: 32px; font-size: var(--colony-text-md); }

  .alert { display: flex; align-items: center; gap: var(--colony-space-3); flex: none; }
  .alert .item { flex: 1; }
  .alert.seen .title { color: var(--colony-color-text-muted); }


  /* Nothing to show, said kindly. */
  .calm { height: 100%; box-sizing: border-box; padding: var(--colony-space-3); display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: var(--colony-space-1); text-align: center; color: var(--colony-color-text-muted); }
  .calm b { color: var(--colony-color-text); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .calm .chip { width: 44px; height: 44px; margin-bottom: var(--colony-space-1); }
  @container (max-height: 120px) { .calm .chip { display: none; } }

  /* An icon on a tinted square, a colored pill. */
  .chip { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border-radius: var(--colony-radius);
    color: var(--c); background: color-mix(in srgb, var(--c) 16%, transparent); }
  .pill { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-pill);
    font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); line-height: 1.6; white-space: nowrap;
    background: color-mix(in srgb, var(--c) 18%, transparent);
    color: color-mix(in srgb, var(--c) 78%, var(--colony-color-text)); }
  .head { flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-2); min-width: 0; }

  /* A title on its own picture, which fades into the card where the text is. */
  .scene { position: relative; isolation: isolate; overflow: hidden; flex: none; min-width: 0; box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--c) 26%, var(--colony-color-border)); border-radius: var(--colony-radius);
    background: linear-gradient(115deg, color-mix(in srgb, var(--c) 9%, var(--colony-color-surface)),
      color-mix(in srgb, var(--c) 30%, var(--colony-color-surface))); }
  .scene > .back { position: absolute; z-index: -2; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .scene.lit::before { content: ''; position: absolute; z-index: -1; inset: 0;
    background: linear-gradient(90deg, color-mix(in srgb, var(--colony-color-surface) 95%, transparent) 35%,
      color-mix(in srgb, var(--colony-color-surface) 58%, transparent)); }
  .cover { flex: none; position: relative; overflow: hidden; box-sizing: border-box; aspect-ratio: 2 / 3; width: 46px; border-radius: var(--colony-radius-sm);
    display: grid; place-items: center; color: color-mix(in srgb, var(--c) 80%, var(--colony-color-text));
    background: linear-gradient(160deg, color-mix(in srgb, var(--c) 55%, var(--colony-color-surface)),
      color-mix(in srgb, var(--c) 16%, var(--colony-color-surface)));
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.28); }
  .cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .cover.square { aspect-ratio: 1; }
  .words { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .words > * { flex: none; max-width: 100%; }

  /* Progress that is worth looking at. */
  .track { position: relative; flex: none; height: 6px; border-radius: 3px; overflow: hidden;
    background: color-mix(in srgb, var(--colony-color-text) 13%, transparent); }
  .track i { position: relative; display: block; height: 100%; min-width: 3px; border-radius: 3px; overflow: hidden;
    background: linear-gradient(90deg, color-mix(in srgb, var(--c) 62%, var(--colony-color-surface)), var(--c)); }
  .track.live i::after { content: ''; position: absolute; inset: 0; transform: translateX(-100%);
    background: linear-gradient(90deg, transparent, color-mix(in srgb, white 45%, transparent), transparent);
    animation: shine 2.6s ease-in-out infinite; }
  @keyframes shine { 60%, 100% { transform: translateX(100%); } }
  @keyframes run { to { width: 100%; } }
  @keyframes bounce { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
  @keyframes pulse { 50% { opacity: 0.35; } }
  .eq { display: inline-flex; align-items: flex-end; gap: 2px; width: 12px; height: 11px; }
  .eq i { flex: 1; height: 100%; border-radius: 1px; background: currentColor; transform-origin: bottom; animation: bounce 0.9s ease-in-out infinite; }
  .eq i:nth-child(2) { animation-duration: 1.25s; animation-delay: -0.4s; } .eq i:nth-child(3) { animation-duration: 1.05s; animation-delay: -0.7s; }
  .beat { width: 7px; height: 7px; border-radius: 50%; background: currentColor; animation: pulse 2s ease-in-out infinite; }

  .stream { display: flex; gap: var(--colony-space-3); padding: var(--colony-space-3); flex: 1 0 auto; max-height: 190px; min-height: 104px; }
  .stream .cover { width: auto; align-self: stretch; }
  .stream .cover.square { align-self: center; height: 78px; }
  .stream .words { justify-content: center; }
  .stream .title { font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); }
  .stream .facts { display: flex; align-items: center; gap: var(--colony-space-1) var(--colony-space-3); min-width: 0; overflow: hidden;
    font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .facts > span { display: inline-flex; align-items: center; gap: 5px; min-width: 0; white-space: nowrap; }
  .facts > span > span { overflow: hidden; text-overflow: ellipsis; }
  .facts .avatar { background: color-mix(in srgb, var(--c) 40%, var(--colony-color-surface)); color: var(--colony-color-text); font-weight: var(--colony-weight-bold); }
  .stream .timing { display: flex; align-items: center; gap: var(--colony-space-2); margin-top: 3px; font-size: var(--colony-text-xs);
    color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .stream .timing .track { flex: 1; }
  @container (max-width: 330px) { .stream .where, .stream .pill .txt { display: none; } .stream { padding: var(--colony-space-2); } }
  @container (max-height: 150px) { .stream { min-height: 100px; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-2) var(--colony-space-2); }
    .streams .head { display: none; } .load .cover { width: 38px; } }
  @container (min-width: 620px) { .list.wide { display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: max-content; align-content: start; } }

  .load { display: flex; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-2) var(--colony-space-2); }
  .num { flex: none; font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.1;
    font-variant-numeric: tabular-nums; }
  .num small { font-size: 0.6em; font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted); margin-inline-start: 2px; }
  .load .track { margin-top: 3px; }
  @container (max-width: 270px) { .load .num { font-size: var(--colony-text-lg); } }

  .next { display: flex; align-items: flex-end; gap: var(--colony-space-3); padding: var(--colony-space-3); min-height: 116px; }
  .next .cover { width: 58px; }
  .next .title { font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); }
  .next .pill { align-self: flex-start; }
  .agenda { display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: center; gap: var(--colony-space-2) var(--colony-space-3); flex: none; }
  .leaf { align-self: start; margin-top: 3px; overflow: hidden; text-align: center; border-radius: var(--colony-radius-sm);
    border: 1px solid var(--colony-color-border); background: var(--colony-color-surface-raised); }
  .leaf small { display: block; font-size: 10px; line-height: 1.6; font-weight: var(--colony-weight-bold); text-transform: uppercase; letter-spacing: 0.04em;
    color: var(--colony-color-text-muted); background: color-mix(in srgb, var(--colony-color-text) 8%, transparent); }
  .leaf b { display: block; font-family: var(--colony-font-display); font-size: var(--colony-text-lg); line-height: 1.45; }
  .leaf.today { border-color: var(--colony-color-accent); }
  .leaf.today small { color: var(--colony-color-accent-contrast); background: var(--colony-color-accent); }
  .airing { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; }
  .airing .cover { width: 34px; }
  @container (max-width: 300px) { .airing .pill .txt { display: none; } .agenda { column-gap: var(--colony-space-2); } .airing { gap: var(--colony-space-2); } }
  @container (max-height: 260px) { .next { display: none; } .leaf.echo { visibility: hidden; } }
  @container (min-height: 260.01px) { .again { display: none !important; } }

  .shelf { position: relative; height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    display: flex; flex-direction: column; justify-content: center; gap: var(--colony-space-3); isolation: isolate; }
  .counts { flex: none; display: flex; flex-wrap: wrap; gap: var(--colony-space-2); }
  .count { flex: 1 1 100px; min-width: 0; display: flex; align-items: center; gap: var(--colony-space-2); box-sizing: border-box;
    padding: var(--colony-space-2); border-radius: var(--colony-radius); border: 1px solid color-mix(in srgb, var(--c) 24%, transparent);
    background: linear-gradient(135deg, color-mix(in srgb, var(--c) 17%, transparent), color-mix(in srgb, var(--c) 5%, transparent)); }
  .count > div { min-width: 0; }
  .count .l { display: block; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .newest { flex: 1; min-height: 0; max-height: 210px; display: flex; flex-direction: column; gap: var(--colony-space-1); }
  .newest .day { font-size: 11px; }
  .posters { flex: 1; min-height: 0; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--colony-space-2); overflow: hidden; }
  .posters .cover { width: auto; height: 100%; }
  @container (max-width: 400px) { .count { flex-basis: 84px; } .count .chip { display: none; } .count .num { font-size: var(--colony-text-lg); } }
  @container (max-height: 150px) { .shelf { gap: var(--colony-space-2); padding-top: 0; } .newest .day { display: none; } }
  @container (max-height: 150px) and (max-width: 440px) { .newest { display: none; } }
  @container (max-height: 90px) { .newest, .count .chip { display: none; } .shelf { padding-bottom: var(--colony-space-1); } .counts { flex-wrap: nowrap; }
    .count { padding: 4px var(--colony-space-2); flex-basis: 0; } .count > div { display: flex; align-items: baseline; gap: 5px; } .count .num { font-size: var(--colony-text-lg); } }

  .speeds { flex: none; display: flex; gap: var(--colony-space-2); padding: 0 var(--colony-space-3) var(--colony-space-2); }
  .speed { flex: 1; position: relative; isolation: isolate; overflow: hidden; min-width: 0; display: flex; align-items: center; gap: var(--colony-space-2);
    padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-2) var(--colony-space-2); border-radius: var(--colony-radius);
    border: 1px solid color-mix(in srgb, var(--c) 24%, transparent); background: color-mix(in srgb, var(--c) 8%, transparent); }
  .speed svg { position: absolute; z-index: -1; inset: 0 0 0 auto; width: calc(100% - 130px); height: 100%;
    mask-image: linear-gradient(to right, transparent, black 48px); }
  .speed path.area { fill: color-mix(in srgb, var(--c) 20%, transparent); }
  .speed path.line { fill: none; stroke: var(--c); stroke-width: 1.5; vector-effect: non-scaling-stroke; opacity: 0.75; }
  .speed .l { display: block; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; }
  .speed .num { font-size: var(--colony-text-lg); white-space: nowrap; }
  .speed.small { flex: 0 1 auto; }
  .torrents.sized { container-type: size; }
  @container (max-height: 250px) { .speeds { display: none; } }
  @container (min-height: 250.01px) { .foot .figure { display: none; } }
  @container (max-width: 520px) { .speed.small { display: none; } }
  td .pg .track { flex: 1; }
  td .mark { display: inline-grid; place-items: center; width: 22px; height: 22px; margin-inline-end: var(--colony-space-2); vertical-align: middle;
    border-radius: var(--colony-radius-sm); color: var(--dot); background: color-mix(in srgb, var(--dot) 16%, transparent); }
  tbody tr:hover { background: color-mix(in srgb, var(--colony-color-text) 4%, transparent); }

  .health { flex: none; display: flex; align-items: center; gap: var(--colony-space-3); }
  .health .ring { flex: none; width: 48px; height: 48px; }
  .ring circle { fill: none; stroke-width: 4; stroke: color-mix(in srgb, var(--colony-color-text) 13%, transparent); }
  .ring .good { stroke: var(--colony-color-up); } .ring .bad { stroke: var(--colony-color-down); }
  .ring text { font: 600 13px var(--colony-font-display); fill: var(--colony-color-text); text-anchor: middle; dominant-baseline: central; }
  .health .title { flex: none; font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(138px, 1fr)); gap: var(--colony-space-2); align-content: start; overflow-y: auto; min-height: 0; }
  .tile { min-width: 0; box-sizing: border-box; display: flex; align-items: center; gap: var(--colony-space-2); padding: var(--colony-space-2);
    border-radius: var(--colony-radius); border: 1px solid color-mix(in srgb, var(--c) 28%, transparent); background: color-mix(in srgb, var(--c) 8%, transparent); }
  .tile .mark { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; color: var(--c);
    background: color-mix(in srgb, var(--c) 18%, transparent); }
  .tile.down { grid-column: 1 / -1; }
  .tile.off { opacity: 0.6; border-style: dashed; }
  @container (max-height: 190px) { .health .ring { width: 34px; height: 34px; } .tile { padding: 4px var(--colony-space-2); } .tile:not(.down) .sub { display: none; } }
  @container (max-width: 260px) { .health .sub { display: none; } .health { gap: var(--colony-space-2); } }

  /* Watch history: a card per play, on a blur of its own poster. */
  .past { display: flex; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-2) var(--colony-space-2); }
  .scene.soft > .back { filter: blur(14px); transform: scale(1.25); opacity: 0.85; }
  .past .cover { width: 40px; } .past .cover.square { width: 44px; }
  .past .facts { display: flex; align-items: center; gap: var(--colony-space-1) var(--colony-space-3); min-width: 0; overflow: hidden;
    font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .past .end { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 5px; }
  .past .end .track { width: 64px; }
  .when { flex: none; display: flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); }
  .when::after { content: ''; flex: 1; height: 1px; background: var(--colony-color-border); }
  .list.wide > .when { grid-column: 1 / -1; }
  .history .counts { flex-wrap: nowrap; } .history .count { flex: 1 1 0; }
  @container (max-width: 400px) { .past .where { display: none; } }
  @container (max-width: 330px) { .past .pill .txt { display: none; } }
  @container (max-height: 260px) { .history .count { padding: 3px var(--colony-space-2); } .history .count .chip { display: none; }
    .history .count > div { display: flex; align-items: baseline; gap: 5px; } .history .count .num { font-size: var(--colony-text-md); } }
  @container (max-height: 260px) and (max-width: 400px) { .when-wide { display: none; } }
  @container (max-height: 150px) { .history .counts { display: none; } }

  @media (prefers-reduced-motion: reduce) { .eq i, .beat, .track i, .track.live i::after { animation: none !important; } .eq i:nth-child(2) { height: 60%; } }
`;

/** A design-system element (`colony-icon`, `colony-badge`, `colony-button`). */
function ds(tag: string, attrs: Record<string, string>, text?: string) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
const icon = (name: string, size = 16, label = '') =>
  ds('colony-icon', { name, size: String(size), ...(label ? { label } : {}) });

function bar(fraction: number | null, cls = '') {
  const b = el('div', `bar ${cls}`.trim());
  const fill = el('i');
  const percent = Math.round((fraction ?? 0) * 100);
  fill.style.width = `${percent}%`;
  b.setAttribute('role', 'progressbar');
  b.setAttribute('aria-valuemin', '0');
  b.setAttribute('aria-valuemax', '100');
  b.setAttribute('aria-valuenow', String(percent));
  b.append(fill);
  return b;
}

/** A thicker bar in the color of the thing it's in; `live` adds a passing shine. */
function track(fraction: number | null, live = false) {
  const b = bar(fraction);
  b.className = live ? 'track live' : 'track';
  return b;
}

const HUES = ['c1', 'c2', 'c3', 'c4'];
/** The same title always gets the same color, also without a picture. */
function hue(title: string) {
  let n = 0;
  for (const ch of title) n = (n * 31 + ch.codePointAt(0)!) >>> 0;
  return HUES[n % HUES.length]!;
}

function chip(glyph: string, cls: string, size = 18) {
  const c = el('span', `chip ${cls}`);
  c.append(icon(glyph, size));
  return c;
}

/** With an icon, the text goes away where a widget is too narrow for both (`.txt`). */
function pill(cls: string, text: string, before?: Node) {
  const p = el('span', `pill ${cls}`, before ? undefined : text);
  if (before) p.append(before, el('span', 'txt', text));
  p.title = text;
  return p;
}

function equalizer() {
  const e = el('span', 'eq');
  e.append(el('i'), el('i'), el('i'));
  return e;
}

/** "<big>4.2</big> MiB/s": the unit smaller than the number. */
function big(value: string) {
  const [, n, unit] = /^([\d.,\s\u00a0\u202f]*\d)(.*)$/.exec(value) ?? ['', value, ''];
  const b = el('span', 'num', n);
  if (unit) b.append(el('small', '', unit.trim()));
  return b;
}

/** "1 h 5 min", "12 min", "under a minute". */
function span(seconds: number) {
  const m = Math.round(seconds / 60);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  if (m >= 2880) return `${Math.round(m / 1440)} days`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/** Nothing to show: an icon and a friendly line instead of an empty box. */
function calm(glyph: string, cls: string, title: string, text: string) {
  const frame = el('div', 'frame');
  const box = el('div', 'calm');
  box.append(chip(glyph, cls, 22), el('b', '', title), el('span', '', text));
  frame.append(box);
  return [frame];
}

function framed(...inside: Node[]) {
  const frame = el('div', 'frame');
  frame.append(...inside);
  return [frame];
}

function item(title: string, side: string, sub: string, sideCls = '') {
  const box = el('div', 'item');
  const line = el('div', 'line');
  line.append(el('span', 'title', title));
  if (side) line.append(el('span', `side ${sideCls}`.trim(), side));
  box.append(line);
  if (sub) box.append(el('span', 'sub', sub));
  box.title = [title, sub].filter(Boolean).join(' — ');
  return box;
}

/** "<b>3</b> streams · 1 converting" */
function summary(parts: (string | [string, string] | null)[]) {
  const p = el('p', 'summary');
  let first = true;
  for (const part of parts) {
    if (!part) continue;
    if (!first) p.append(' · ');
    first = false;
    if (typeof part === 'string') p.append(part);
    else p.append(el(part[1] === 'bad' ? 'span' : 'b', part[1], part[0]));
  }
  return p;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.queue();
  }
  set options(v: unknown) {
    this.opts = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    this.queue();
  }
  set size(_v: string) {
    this.queue();
  }
  connectedCallback() {
    this.queue();
  }
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.#pictures = this.#inUse;
      this.#inUse = new Map();
      const style = el('style');
      style.textContent = CSS;
      // Keep the place in a long list, and the keyboard's, over a refresh.
      const scroll = this.root.querySelector('.list, .scroll')?.scrollTop ?? 0;
      const focused = (this.root.activeElement as HTMLElement | null)?.dataset.key;
      this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
      const list = this.root.querySelector('.list, .scroll');
      if (list && scroll && !this.toTop) list.scrollTop = scroll;
      this.toTop = false;
      if (focused) this.root.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
    });
  }
  /** The next render shows another list: start at its top. */
  protected toTop = false;
  protected abstract view(d: D): Node[];

  /** The settings of this widget on this board. */
  protected opts: Record<string, unknown> = {};

  /** Pictures already loaded are used again, so a refresh doesn't make them flicker. */
  #pictures = new Map<string, HTMLImageElement[]>();
  #inUse = new Map<string, HTMLImageElement[]>();
  #picture(cls: string, url: string, onFail: (img: HTMLImageElement) => void) {
    const key = `${cls} ${url}`;
    let img = this.#pictures.get(key)?.pop();
    if (!img) {
      const made = (img = el('img', cls));
      made.alt = '';
      made.loading = 'lazy';
      made.decoding = 'async';
      made.referrerPolicy = 'no-referrer';
      made.addEventListener('error', () => onFail(made));
      made.src = url;
    }
    this.#inUse.set(key, [...(this.#inUse.get(key) ?? []), img]);
    return img;
  }
  /** A picture, or `other` when there is none or it doesn't load. */
  protected art(cls: string, url: string | null, other: () => HTMLElement | null): Node | null {
    if (!url || this.#broken.has(url)) return other();
    return this.#picture(cls, url, (img) => {
      this.#broken.add(url);
      const instead = other();
      if (instead) img.replaceWith(instead);
      else img.remove();
    });
  }
  readonly #broken = new Set<string>();
  protected poster(url: string | null) {
    return this.art('art', url, () => {
      const box = el('div', 'art');
      box.append(icon('film'));
      return box;
    })!;
  }

  /** A poster, or a colored card with an icon in its place. */
  protected cover(url: string | null, glyph = 'film', cls = '') {
    const box = el('div', `cover ${cls}`.trim());
    const img = this.art('', url, () => icon(glyph, 20));
    if (img) box.append(img);
    return box;
  }
  /** A box with a title's wide picture behind it. */
  protected scene(cls: string, title: string, backdrop: string | null) {
    const box = el('div', `scene ${hue(title)} ${cls}`);
    const back = this.art('back', backdrop, () => {
      box.classList.remove('lit');
      return null;
    });
    if (back) {
      box.classList.add('lit');
      box.append(back);
    }
    return box;
  }

  protected failures(list: Failure[]) {
    return list.map((f) => el('p', 'fail', `${f.server}: ${f.message}`));
  }

  protected relative(t: string) {
    return this.context?.format && t ? this.context.format.relative(t) : '';
  }
}

class Streams extends Base<StreamsData> {
  protected view(d: StreamsData) {
    if (!d.streams.length)
      return calm('play', 'c2', 'All quiet', `Nothing is playing on ${d.server}.`);
    const pad = el('div', 'pad');
    const head = el('div', 'head');
    head.append(
      pill('up', plural(d.streams.length, 'stream', 'streams'), el('i', 'beat')),
      ...(d.transcoding ? [pill('degraded', `${d.transcoding} converting`)] : []),
    );
    const list = el('div', d.streams.length > 1 ? 'list wide' : 'list');
    for (const s of d.streams) list.append(this.#card(s));
    pad.append(head, list);
    pad.classList.add('streams');
    return framed(pad);
  }

  #card(s: StreamsData['streams'][number]) {
    const paused = s.state === 'paused';
    const music = s.kind === 'music';
    const card = this.scene('stream', s.title, s.backdrop);
    const words = el('div', 'words');
    const top = el('div', 'line');
    top.append(
      el('span', 'title', s.title),
      paused
        ? pill('muted', 'Paused')
        : s.state === 'buffering'
          ? pill('degraded', 'Buffering')
          : pill('up', 'Playing', equalizer()),
    );
    words.append(top);
    if (s.subtitle) words.append(el('span', 'sub', s.subtitle));

    const facts = el('div', 'facts');
    const fact = (cls: string, mark: Node, text: string) => {
      const f = el('span', cls);
      f.append(mark, el('span', '', text));
      facts.append(f);
    };
    if (s.user) fact('', el('span', 'avatar', [...s.user][0]), s.user);
    if (s.player) fact('where', icon('monitor', 13), s.player);
    if (s.from) fact('where', icon('server', 13), s.from);
    if (s.transcoding) facts.append(pill('degraded', 'Converting'));
    if (facts.childNodes.length) words.append(facts);

    const timing = el('div', 'timing');
    const line = track(s.progress);
    if (s.state === 'playing' && s.left) {
      // Moves on by itself until the next refresh.
      (line.firstElementChild as HTMLElement).style.animation = `run ${s.left}s linear forwards`;
    }
    timing.append(line);
    if (s.left !== null) timing.append(el('span', '', `${span(s.left)} left`));
    if (s.progress !== null) words.append(timing);

    card.title = [s.title, s.subtitle, [s.user, s.player].filter(Boolean).join(' on ')]
      .filter(Boolean)
      .join(' — ');
    card.append(this.cover(s.poster, music ? 'music' : 'film', music ? 'square' : ''), words);
    return card;
  }
}

class History extends Base<HistoryData> {
  protected view(d: HistoryData) {
    if (!d.items.length && !d.today?.plays && !d.failures.length)
      return calm('history', 'c3', 'Nothing yet', 'What people watch shows up here.');
    const pad = el('div', 'pad history');
    if (d.today) pad.append(this.#today(d.today));
    pad.append(...this.failures(d.failures));
    if (!d.items.length) {
      pad.append(el('p', 'empty', 'Nothing was watched yet.'));
      return framed(pad);
    }
    // Name the media server only when there is more than one.
    const several = new Set(d.items.map((i) => i.from)).size > 1;
    const list = el('div', d.items.length > 1 ? 'list wide' : 'list');
    let shown = '';
    for (const p of d.items) {
      const day = p.playing ? 'Watching now' : this.#day(p.at);
      if (day !== shown) list.append(el('div', 'when', (shown = day)));
      list.append(this.#card(p, several));
    }
    pad.append(list);
    return framed(pad);
  }

  #today(t: NonNullable<HistoryData['today']>) {
    const f = this.context?.format;
    const counts = el('div', 'counts');
    for (const [value, one, many, glyph, cls] of [
      [t.plays, 'play', 'plays', 'play', 'c1'],
      [t.hours, 'hour', 'hours', 'clock', 'c2'],
      [t.users, 'person', 'people', 'users', 'c3'],
    ] as const) {
      const box = el('div', `count ${cls}`);
      const text = el('div');
      text.append(
        el('span', 'num', f ? f.number(value, { maximumFractionDigits: 1 }) : String(value)),
        el('span', 'l', value === 1 ? one : many),
      );
      text.lastElementChild!.append(el('span', 'when-wide', ' today'));
      box.title = `${value} ${value === 1 ? one : many} today`;
      box.append(chip(glyph, cls), text);
      counts.append(box);
    }
    return counts;
  }

  /** "Today", "Yesterday", "Mon, 21 Dec" in the zone Colony shows times in. */
  #day(at: string) {
    const time = Date.parse(at);
    if (!time) return 'Earlier';
    const timeZone = this.context?.format?.prefs?.timezone;
    const as = (t: number, locale: string | undefined, opts: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(t);
    const key = as(time, 'en-CA', DAY);
    if (key === as(Date.now(), 'en-CA', DAY)) return 'Today';
    if (key === as(Date.now() - 86_400_000, 'en-CA', DAY)) return 'Yesterday';
    return as(time, undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  #card(p: HistoryData['items'][number], several: boolean) {
    const music = p.kind === 'music';
    const card = this.scene('past soft', p.title, p.poster);
    const words = el('div', 'words');
    words.append(el('span', 'title', p.title));
    if (p.subtitle) words.append(el('span', 'sub', p.subtitle));
    const facts = el('div', 'facts');
    const fact = (cls: string, mark: Node, text: string) => {
      const f = el('span', cls);
      f.append(mark, el('span', '', text));
      facts.append(f);
    };
    // A color per person, so one is easy to follow down the list.
    if (p.user) fact('', el('span', `avatar ${hue(p.user)}`, [...p.user][0]), p.user);
    if (p.player) fact('where', icon('monitor', 13), p.player);
    if (several && p.from) fact('where', icon('server', 13), p.from);
    if (facts.childNodes.length) words.append(facts);

    const end = el('div', 'end');
    const percent = p.progress === null ? '' : `${Math.floor(p.progress * 100)}%`;
    if (p.playing) end.append(pill('up', 'Playing', equalizer()));
    else {
      if (p.watched) end.append(pill('up', 'Watched', icon('check', 12)));
      else if (percent) end.append(el('span', 'side', `${percent} seen`));
    }
    if (p.progress !== null && !p.watched) end.append(track(p.progress, p.playing));
    if (!p.playing) end.append(el('span', 'side', this.relative(p.at)));

    card.title = [
      p.title,
      p.subtitle,
      [p.user, p.player].filter(Boolean).join(' on '),
      p.watched ? 'watched' : percent,
    ]
      .filter(Boolean)
      .join(' — ');
    card.append(this.cover(p.poster, music ? 'music' : 'film', music ? 'square' : ''), words, end);
    return card;
  }
}

const POPULAR: Record<PopularKind, [label: string, icon: string, empty: string]> = {
  movies: ['Movies', 'film', 'No movies were watched.'],
  shows: ['Shows', 'monitor', 'No shows were watched.'],
  people: ['People', 'user', 'Nobody watched anything.'],
  devices: ['Devices', 'play', 'Nothing was watched.'],
};

class Popular extends Base<PopularData> {
  #kind: PopularKind | null = null;

  #select(kind: PopularKind) {
    this.#kind = kind;
    this.toTop = true;
    this.queue();
  }

  protected view(d: PopularData) {
    const pad = el('div', 'pad');
    const current = d.lists.find((l) => l.kind === this.#kind) ?? d.lists[0];
    if (!current)
      return [el('p', 'empty', 'Names are switched off in the settings of this widget.')];
    if (d.lists.length > 1) {
      const tabs = el('div', 'tabs icons');
      tabs.setAttribute('role', 'tablist');
      d.lists.forEach(({ kind }, n) => {
        const [label, glyph] = POPULAR[kind];
        const b = el('button');
        b.type = 'button';
        b.dataset.key = kind;
        b.title = label;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-selected', String(kind === current.kind));
        b.tabIndex = kind === current.kind ? 0 : -1;
        b.append(icon(glyph, 14), el('span', '', label));
        b.addEventListener('click', () => this.#select(kind));
        b.addEventListener('keydown', (e) => {
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          const next = d.lists[(n + step + d.lists.length) % d.lists.length]!.kind;
          this.root.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus();
          this.#select(next);
        });
        tabs.append(b);
      });
      pad.append(tabs);
    }
    const f = this.context?.format;
    const n = (v: number) => (f ? f.number(v, { maximumFractionDigits: 0 }) : String(v));
    const [label, , empty] = POPULAR[current.kind];
    pad.append(
      summary([
        d.lists.length > 1 ? null : [label, ''],
        `Last ${d.days} days`,
        d.only ? `the latest ${n(d.only)} plays` : null,
      ]),
    );
    if (!current.items.length) {
      pad.append(el('p', 'empty', empty));
      return [pad];
    }
    const titles = current.kind === 'movies' || current.kind === 'shows';
    const most = Math.max(...current.items.map((i) => i.plays));
    const list = el('div', 'list');
    if (d.lists.length > 1) list.setAttribute('role', 'tabpanel');
    current.items.forEach((i, at) => {
      const row = el('div', `rank ${at === 0 ? 'first' : ''}`.trim());
      row.append(el('span', 'place', String(at + 1)));
      if (titles) row.append(this.poster(i.poster));
      else if (current.kind === 'people') row.append(el('span', 'avatar big', [...i.name][0]));
      const text = el('div', 'item');
      const line = el('div', 'line');
      line.append(
        el('span', 'title', i.name),
        el('span', 'side', `${n(i.plays)} ${i.plays === 1 ? 'play' : 'plays'}`),
      );
      const sub = [
        i.detail,
        i.people ? `${n(i.people)} ${i.people === 1 ? 'person' : 'people'}` : '',
        i.hours === null ? '' : i.hours < 1 ? 'under an hour' : `${n(i.hours)} h`,
      ].filter(Boolean);
      text.append(line);
      if (sub.length) text.append(el('span', 'sub', sub.join(' · ')));
      const share = el('div', 'bar');
      const fill = el('i');
      fill.style.width = `${(i.plays / most) * 100}%`;
      share.append(fill);
      text.append(share);
      text.title = [i.name, ...sub].join(' — ');
      row.append(text);
      list.append(row);
    });
    pad.append(list);
    return [pad];
  }
}

const SEVERITY = {
  high: ['High', 'down'],
  warning: ['Warning', 'degraded'],
  low: ['Low', 'neutral'],
} as const;

class Alerts extends Base<AlertsData> {
  protected view(d: AlertsData) {
    const pad = el('div', 'pad');
    if (d.items.length)
      pad.append(summary([d.open ? [`${d.open} not acknowledged`, 'bad'] : 'All acknowledged']));
    pad.append(...this.failures(d.failures));
    if (!d.items.length) {
      pad.append(
        el('p', 'empty', this.opts.show === 'all' ? 'No rule was broken yet.' : 'No open alerts.'),
      );
      return [pad];
    }
    const several = new Set(d.items.map((i) => i.from)).size > 1;
    const list = el('div', 'list');
    for (const a of d.items) {
      const row = el('div', `alert ${a.acknowledged ? 'seen' : ''}`.trim());
      const [label, tone] = SEVERITY[a.severity];
      row.append(
        item(
          a.rule,
          this.relative(a.at),
          [a.user, several ? a.from : '', a.acknowledged ? 'acknowledged' : '']
            .filter(Boolean)
            .join(' · '),
        ),
        ds('colony-badge', { tone: a.acknowledged ? 'neutral' : tone }, label),
      );
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

const LIBRARY: Record<string, [icon: string, cls: string]> = {
  Movies: ['film', 'c1'],
  Series: ['tv', 'c2'],
  Episodes: ['layers', 'c3'],
  Artists: ['user', 'c4'],
  Songs: ['music', 'c2'],
};

class Library extends Base<LibraryData> {
  protected view(d: LibraryData) {
    if (!d.counts.length)
      return calm('film', 'c1', 'Nothing here yet', `${d.server} has no libraries yet.`);
    const f = this.context?.format;
    const shelf = el('div', 'shelf');
    const counts = el('div', 'counts');
    for (const c of d.counts) {
      const [glyph, cls] = LIBRARY[c.label] ?? ['layers', 'c1'];
      const box = el('div', `count ${cls}`);
      const text = el('div');
      text.append(
        el('span', 'num', f ? f.number(c.count) : String(c.count)),
        el('span', 'l', c.label),
      );
      box.append(chip(glyph, cls), text);
      counts.append(box);
    }
    shelf.append(counts);
    if (d.recent.length) {
      const newest = el('div', 'newest');
      const row = el('div', 'posters');
      for (const r of d.recent) {
        const cover = this.cover(r.poster, 'film', hue(r.title));
        cover.title = r.title;
        cover.setAttribute('role', 'img');
        cover.setAttribute('aria-label', r.title);
        row.append(cover);
      }
      newest.append(el('span', 'day', 'Added last'), row);
      shelf.append(newest);
    }
    return framed(shelf);
  }
}

class Upcoming extends Base<UpcomingData> {
  protected view(d: UpcomingData) {
    if (!d.items.length)
      return calm(
        'calendar',
        'c3',
        'Nothing on the way',
        `Nothing in the next ${plural(d.days, 'day', 'days')} on ${d.server}.`,
      );
    const pad = el('div', 'pad');
    const list = el('div', 'list');
    // The next one that isn't out yet gets the big picture, where there is room for it.
    const now = Date.now();
    const next = d.items.find((u) => !u.have && Date.parse(u.at) > now);
    if (next) list.append(this.#next(next));
    const agenda = el('div', 'agenda');
    let lastDay = '';
    let shown = '';
    for (const u of d.items) {
      const day = this.#day(d, u.at);
      const key = day('en-CA', DAY);
      const again = u === next ? ' again' : '';
      const leaf = el('div', `leaf${again}`);
      if (key !== lastDay) {
        // Shown again after the big picture; not where that is a row like the others.
        if (key === shown) leaf.classList.add('echo');
        const today = key === this.#day({ service: 'sonarr' }, now)('en-CA', DAY);
        if (today) leaf.classList.add('today');
        leaf.append(
          el('small', '', day(undefined, { weekday: 'short' })),
          el('b', '', day('en', { day: 'numeric' })),
        );
        leaf.title = day(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      } else leaf.style.visibility = 'hidden';
      // Its day still has to show on the row after it when it's in the big picture.
      if (u !== next) lastDay = key;
      shown = key;
      agenda.append(leaf, this.#row(d, u, again));
    }
    if (d.items.length > 1 || !next) list.append(agenda);
    else {
      agenda.classList.add('again');
      list.append(agenda);
    }
    pad.append(list);
    return framed(pad);
  }

  /** Format a moment as a day: a movie has a date, an episode a time in your zone. */
  #day(d: Pick<UpcomingData, 'service'>, at: string | number) {
    const timeZone = d.service === 'radarr' ? 'UTC' : this.context?.format?.prefs?.timezone;
    return (locale: string | undefined, opts: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, { ...opts, ...(timeZone ? { timeZone } : {}) }).format(
        new Date(at),
      );
  }

  #next(u: UpcomingData['items'][number]) {
    const box = this.scene('next', u.title, u.backdrop);
    const words = el('div', 'words');
    words.append(
      pill('c1', ['Next up', this.relative(u.at)].filter(Boolean).join(' · ')),
      el('span', 'title', u.title),
      el('span', 'sub', u.subtitle),
    );
    box.title = `${u.title} — ${u.subtitle}`;
    box.append(this.cover(u.poster), words);
    return box;
  }

  #row(d: UpcomingData, u: UpcomingData['items'][number], again: string) {
    const f = this.context?.format;
    const row = el('div', `airing ${hue(u.title)}${again}`);
    row.append(this.cover(u.poster), item(u.title, '', u.subtitle));
    (row.lastElementChild as HTMLElement).style.flex = '1';
    if (u.have) row.append(pill('up', 'Downloaded', icon('check', 12)));
    else if (d.service === 'sonarr' && f) row.append(el('span', 'side', f.time(u.at)));
    return row;
  }
}
const DAY = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;

/** Sonarr's and Radarr's "1.02:03:04" or "02:03:04" in seconds. */
function seconds(timeLeft: string) {
  const m = /^(?:(\d+)\.)?(\d+):(\d+):(\d+)/.exec(timeLeft);
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number];
  return ((d * 24 + h) * 60 + min) * 60 + s;
}

const QUEUE_STATUS: Record<string, string> = {
  downloading: 'Downloading',
  paused: 'Paused',
  queued: 'Waiting its turn',
  completed: 'Downloaded',
  delay: 'Delayed',
  warning: 'Warning',
  failed: 'Failed',
  downloadClientUnavailable: 'Download client unavailable',
};

class Queue extends Base<QueueData> {
  protected view(d: QueueData) {
    if (!d.items.length)
      return calm('check', 'up', 'All caught up', `${d.server} is not downloading anything.`);
    const pad = el('div', 'pad');
    const head = el('div', 'head');
    head.append(
      pill('c2', plural(d.total, 'download', 'downloads'), icon('download', 12)),
      ...(d.problems ? [pill('down', `${d.problems} stuck`, icon('alert', 12))] : []),
    );
    const list = el('div', 'list');
    for (const q of d.items) {
      const active = !q.problem && q.status === 'downloading';
      const row = this.scene('load', q.title, q.backdrop);
      const left = seconds(q.timeLeft);
      const words = el('div', 'words');
      const status = active && left ? `${span(left)} left` : (QUEUE_STATUS[q.status] ?? q.status);
      words.append(
        el('span', 'title', q.title),
        el(
          'span',
          q.problem ? 'sub bad' : 'sub',
          q.problem ?? [q.subtitle, status].filter(Boolean).join(' · '),
        ),
      );
      const line = track(q.progress, active);
      if (q.problem) line.classList.add('down');
      else if (q.progress === 1) line.classList.add('up');
      words.append(line);
      row.title = [q.title, q.subtitle, q.problem ?? status].filter(Boolean).join(' — ');
      row.append(this.cover(q.poster), words);
      if (q.progress !== null) row.append(big(`${Math.floor(q.progress * 100)}%`));
      list.append(row);
    }
    pad.append(head, list);
    return framed(pad);
  }
}

type Tab = 'missing' | 'queued';

class Wanted extends Base<WantedData> {
  #tab: Tab = 'missing';

  #select(tab: Tab) {
    this.#tab = tab;
    this.toTop = true;
    this.queue();
  }

  protected view(d: WantedData) {
    const pad = el('div', 'pad');
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const f = this.context?.format;
    const n = (v: number) => (f ? f.number(v) : String(v));
    for (const [key, label, glyph] of [
      ['missing', 'Missing', 'search'],
      ['queued', 'Queued', 'download'],
    ] as const) {
      const { items, total } = d[key];
      const count = items.length < total ? `${n(items.length)}/${n(total)}` : n(total);
      const b = el('button');
      b.type = 'button';
      b.dataset.key = key;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(key === this.#tab));
      b.tabIndex = key === this.#tab ? 0 : -1;
      b.title = items.length < total ? `The first ${n(items.length)} of ${n(total)}` : '';
      b.append(icon(glyph, 14), `${label} (${count})`);
      b.addEventListener('click', () => this.#select(key));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const other = key === 'missing' ? 'queued' : 'missing';
        this.root.querySelector<HTMLElement>(`[data-key="${other}"]`)?.focus();
        this.#select(other);
      });
      tabs.append(b);
    }
    pad.append(tabs, ...this.failures(d.failures));
    const { items } = d[this.#tab];
    if (!items.length) {
      pad.append(
        el('p', 'empty', this.#tab === 'missing' ? 'Nothing is missing.' : 'Nothing is queued.'),
      );
      return [pad];
    }
    const list = el('div', 'list');
    list.setAttribute('role', 'tabpanel');
    for (const i of items) list.append(this.#row(i));
    pad.append(list);
    return [pad];
  }

  #row(i: WantedItem) {
    const row = el('div', 'poster-row');
    const text = el('div', 'text');
    text.append(
      ds('colony-badge', { tone: i.kind === 'movie' ? 'accent' : 'neutral' }, KIND[i.kind]),
      el('span', 'title', i.title),
    );
    const w = i.download;
    const percent = w && w.progress !== null ? `${Math.round(w.progress * 100)}%` : '';
    const sub = w?.problem ?? [i.subtitle, percent].filter(Boolean).join(' · ');
    if (sub) text.append(el('span', w?.problem ? 'sub bad' : 'sub', sub));
    if (w) text.append(bar(w.progress, w.problem ? 'bad' : ''));
    row.title = [i.title, i.subtitle, w?.problem].filter(Boolean).join(' — ');
    row.append(this.poster(i.poster), text);
    return row;
  }
}

const KIND = { movie: 'Movie', episode: 'Episode' };

/** "2026-12" and a number of months → "2027-01". */
function addMonths(month: string, n: number) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

class Calendar extends Base<CalendarData> {
  /** Shown month; null follows today. */
  #month: string | null = null;
  /** The day whose releases are listed. */
  #day: string | null = null;

  #go(month: string | null, day: string | null = null) {
    this.#month = month;
    this.#day = day;
    this.toTop = true;
    this.queue();
  }

  /** The day something is on, "2026-12-23": a movie's date as it is, an episode's in your zone. */
  #dayOf(at: string | number, kind: 'movie' | 'episode') {
    const timeZone = kind === 'movie' ? 'UTC' : this.context?.format?.prefs?.timezone;
    return new Intl.DateTimeFormat('en-CA', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(at));
  }

  protected view(d: CalendarData) {
    const days = new Map<string, CalendarData['items']>();
    for (const r of d.items) {
      const key = this.#dayOf(r.at, r.kind);
      const list = days.get(key);
      if (list) list.push(r);
      else days.set(key, [r]);
    }
    const pad = el('div', 'pad');
    const frame = el('div', 'month');
    frame.append(pad);
    pad.append(
      ...(this.#day ? this.#dayView(this.#day, days.get(this.#day) ?? []) : this.#grid(d, days)),
    );
    return [frame];
  }

  #button(key: string, glyph: string, label: string, onClick: () => void, enabled = true) {
    const b = el('button');
    b.type = 'button';
    b.dataset.key = key;
    b.disabled = !enabled;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(glyph, 18));
    b.addEventListener('click', onClick);
    return b;
  }

  #name(day: string, opts: Intl.DateTimeFormatOptions) {
    return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );
  }

  #grid(d: CalendarData, days: Map<string, CalendarData['items']>): Node[] {
    const today = this.#dayOf(Date.now(), 'episode');
    let month = this.#month ?? today.slice(0, 7);
    if (month < d.from) month = d.from;
    if (month > d.to) month = d.to;

    const head = el('div', 'cal-head');
    const title = el('h3', '', this.#name(`${month}-01`, { month: 'long', year: 'numeric' }));
    title.setAttribute('aria-live', 'polite');
    const back = this.#button(
      'prev',
      'chevron-right',
      'Previous month',
      () => this.#go(addMonths(month, -1)),
      month > d.from,
    );
    back.style.transform = 'scaleX(-1)';
    head.append(
      back,
      title,
      this.#button(
        'next',
        'chevron-right',
        'Next month',
        () => this.#go(addMonths(month, 1)),
        month < d.to,
      ),
      this.#button('today', 'calendar', 'This month', () => this.#go(null)),
    );

    const grid = el('div', 'cal');
    const first = new Date(`${month}-01T00:00:00Z`);
    const lead = (first.getUTCDay() + (this.opts.weekStart === 'sunday' ? 0 : 6)) % 7;
    const length = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const cells = Math.ceil((lead + length) / 7) * 7;
    const dayAt = (n: number) =>
      new Date(first.getTime() + (n - lead) * 86400_000).toISOString().slice(0, 10);
    for (let n = 0; n < 7; n++)
      grid.append(el('span', 'wd', this.#name(dayAt(n), { weekday: 'short' }).slice(0, 2)));
    for (let n = 0; n < cells; n++) {
      const day = dayAt(n);
      const list = days.get(day) ?? [];
      const cls = ['d', day.startsWith(month) ? '' : 'out', day === today ? 'today' : '']
        .filter(Boolean)
        .join(' ');
      const cell = list.length ? el('button', cls) : el('span', cls);
      const dots = el('span', 'dots');
      if (list.length) {
        const count = plural(list.length, 'release', 'releases');
        cell.dataset.key = day;
        cell.title = list
          .map((r) => `${r.title} — ${r.subtitle}`)
          .slice(0, 12)
          .join('\n');
        cell.setAttribute(
          'aria-label',
          `${this.#name(day, { day: 'numeric', month: 'long' })}, ${count}`,
        );
        cell.addEventListener('click', () => this.#go(this.#month, day));
        for (const kind of ['episode', 'movie'] as const)
          if (list.some((r) => r.kind === kind)) dots.append(el('i', `dot ${kind}`));
      }
      if (day === today) cell.setAttribute('aria-current', 'date');
      cell.append(el('span', '', String(Number(day.slice(8)))), dots);
      grid.append(cell);
    }

    const legend = el('div', 'legend');
    for (const [kind, label] of [
      ['episode', 'Episodes'],
      ['movie', 'Movies'],
    ] as const) {
      const s = el('span');
      s.append(el('i', `dot ${kind}`), label);
      legend.append(s);
    }
    return [head, ...this.failures(d.failures), grid, legend];
  }

  #dayView(day: string, items: CalendarData['items']): Node[] {
    const head = el('div', 'cal-head');
    head.append(
      this.#button('back', 'arrow-left', 'Back to the month', () => this.#go(this.#month)),
      el('h3', '', this.#name(day, { weekday: 'long', day: 'numeric', month: 'long' })),
    );
    if (!items.length) return [head, el('p', 'empty', 'Nothing comes out on this day.')];
    const list = el('div', 'list');
    const f = this.context?.format;
    for (const r of items) {
      const row = el('div', 'poster-row');
      const text = el('div', 'text');
      text.append(el('span', 'title', r.title), el('span', 'sub', r.subtitle));
      row.title = `${r.title} — ${r.subtitle}`;
      row.append(this.poster(r.poster), text);
      if (r.have) row.append(ds('colony-badge', { tone: 'up' }, 'Downloaded'));
      else if (r.kind === 'episode' && f) row.append(el('span', 'side', f.time(r.at)));
      list.append(row);
    }
    return [head, list];
  }
}

const TORRENT_STATES = {
  downloading: 'Downloading',
  stalled: 'Stalled',
  seeding: 'Seeding',
  paused: 'Paused',
  queued: 'Queued',
  checking: 'Checking',
  error: 'Error',
};

const TORRENT_ICONS: Record<keyof typeof TORRENT_STATES, string> = {
  downloading: 'download',
  stalled: 'clock',
  seeding: 'upload',
  paused: 'pause',
  queued: 'more',
  checking: 'refresh',
  error: 'alert',
};

/** The last minutes as a line beside a number: 100 × 40, the highest at the top. */
function sparkline(values: number[]) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 40');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const top = Math.max(...values, 1);
  const line = values
    .map((v, n) => `${(n / (values.length - 1)) * 100} ${39 - (v / top) * 32}`)
    .join(' L');
  for (const [cls, d] of [
    ['area', `M${line} L100 40 L0 40 Z`],
    ['line', `M${line}`],
  ] as const) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('class', cls);
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** One unit is enough for a time left: "12 h", "25 d". */
function eta(seconds: number | null) {
  if (seconds === null) return '∞';
  const units: [number, string][] = [
    [86400, 'd'],
    [3600, 'h'],
    [60, 'min'],
  ];
  for (const [size, unit] of units)
    if (seconds >= size) return `${Math.round(seconds / size)} ${unit}`;
  return `${Math.round(seconds)} s`;
}

class Torrents extends Base<TorrentsData> {
  #filter = '';

  protected view(d: TorrentsData) {
    const f = this.context?.format;
    const speed = (n: number) => (f ? `${f.bytes(n)}/s` : `${n} B/s`);
    const ratio = (n: number) => (f ? f.number(n, { maximumFractionDigits: 2 }) : n.toFixed(2));
    const box = el('div', 'torrents sized');
    const shown = d.items.filter((t) => !this.#filter || t.state === this.#filter);

    const scroll = el('div', 'scroll');
    if (!shown.length) {
      scroll.append(
        el('p', 'empty', d.items.length ? 'None in this state.' : 'There are no downloads.'),
      );
    } else {
      const table = el('table');
      const head = el('tr');
      for (const [label, cls] of [
        ['Name', ''],
        ['Progress', 'c-progress'],
        ['ETA', 'c-eta'],
        ['Down', 'c-speed'],
        ['Up', 'c-speed'],
        ['Ratio', 'c-ratio'],
      ] as const) {
        const th = el('th', cls, label);
        th.scope = 'col';
        head.append(th);
      }
      const body = el('tbody');
      for (const t of shown) {
        const tr = el('tr', `s-${t.state}`);
        const state = TORRENT_STATES[t.state];
        const name = el('td');
        const mark = el('span', 'mark');
        mark.append(icon(TORRENT_ICONS[t.state], 14, state));
        name.append(mark, t.name);
        name.title = [
          t.name,
          state,
          t.size && f ? f.bytes(t.size) : '',
          d.servers.length > 1 ? t.server : '',
        ]
          .filter(Boolean)
          .join(' — ');
        const progress = el('td', 'c-progress');
        const pg = el('div', 'pg');
        const line = track(t.progress, t.state === 'downloading' && t.down > 0);
        line.style.setProperty('--c', 'var(--dot)');
        // Rounded down: 99.9% isn't done.
        pg.append(el('span', '', `${Math.floor(t.progress * 100)}%`), line);
        progress.append(pg);
        const left = el('td', 'c-eta', eta(t.eta));
        left.title =
          t.eta === null
            ? 'No telling'
            : t.progress < 1
              ? 'Until it is done'
              : 'Until it stops seeding';
        tr.append(
          name,
          progress,
          left,
          el('td', 'c-speed', t.down ? speed(t.down) : '—'),
          el('td', 'c-speed', t.up ? speed(t.up) : '—'),
          el('td', 'c-ratio', t.ratio === null ? '—' : ratio(t.ratio)),
        );
        body.append(tr);
      }
      const thead = el('thead');
      thead.append(head);
      table.append(thead, body);
      scroll.append(table);
    }

    const foot = el('div', 'foot');
    const select = el('select');
    select.dataset.key = 'filter';
    select.setAttribute('aria-label', 'Show');
    const counts = new Map<string, number>();
    for (const t of d.items) counts.set(t.state, (counts.get(t.state) ?? 0) + 1);
    const all = d.items.length < d.total ? `${d.items.length} of ${d.total}` : String(d.total);
    select.append(new Option(`All (${all})`, ''));
    for (const [state, label] of Object.entries(TORRENT_STATES)) {
      const n = counts.get(state) ?? 0;
      if (n || state === this.#filter) select.append(new Option(`${label} (${n})`, state));
    }
    select.value = this.#filter;
    select.addEventListener('change', () => {
      this.#filter = select.value;
      this.toTop = true;
      this.queue();
    });
    const figure = (label: string, value: string) => {
      const s = el('span', 'figure', `${label} `);
      s.append(el('b', '', value));
      return s;
    };
    foot.append(select, el('span', 'fill'));
    if (d.ratio !== null) foot.append(figure('Global ratio', ratio(d.ratio)));
    foot.append(figure('↓', speed(d.down)), figure('↑', speed(d.up)));

    // The same numbers, larger, where there is room; the foot shows them otherwise.
    const speeds = el('div', 'speeds');
    const tile = (cls: string, glyph: string, label: string, value: string, line: number[]) => {
      const t = el('div', `speed ${cls}`);
      const text = el('div');
      text.append(el('span', 'l', label), big(value));
      if (line.length > 1) t.append(sparkline(line));
      t.append(chip(glyph, cls.split(' ')[0]!), text);
      speeds.append(t);
    };
    tile('c2', 'download', 'Download', speed(d.down), d.history.down);
    tile('c4', 'upload', 'Upload', speed(d.up), d.history.up);
    if (d.ratio !== null) tile('c3 small', 'activity', 'Global ratio', ratio(d.ratio), []);
    box.append(...this.failures(d.failures), speeds, scroll, foot);
    return [box];
  }
}

const REQUEST_LABEL = {
  pending: ['Waiting', 'degraded'],
  approved: ['Approved', 'up'],
  declined: ['Declined', 'down'],
  failed: ['Failed', 'down'],
  completed: ['Completed', 'up'],
} as const;
const MEDIA_LABEL = {
  requested: ['Requested', 'accent'],
  partial: ['Partial', 'degraded'],
  available: ['Available', 'up'],
  deleted: ['Deleted', 'neutral'],
} as const;

class Requests extends Base<RequestsData> {
  protected view(d: RequestsData) {
    const pad = el('div', 'pad');
    pad.append(
      summary([
        [`${d.pending} waiting`, ''],
        d.processing ? `${d.processing} in progress` : null,
        `${d.available} available`,
      ]),
    );
    if (!d.items.length) {
      pad.append(
        el(
          'p',
          'empty',
          this.opts.show === 'pending'
            ? 'No requests are waiting for approval.'
            : 'Nobody has asked for anything yet.',
        ),
      );
      return [pad];
    }
    const list = el('div', 'list');
    for (const r of d.items) {
      const row = el('div', 'poster-row request');
      const back = this.art('back', r.backdrop, () => null);
      if (back) row.append(back);
      const text = el('div', 'text');
      const meta = el('div', 'meta');
      const [media, mediaTone] = MEDIA_LABEL[r.media];
      meta.append(r.year || 'TBD', ds('colony-badge', { tone: mediaTone }, media));
      text.append(meta, el('span', 'title', r.title));
      const right = el('div', 'right');
      if (r.by) {
        const who = el('div', 'who');
        who.append(
          this.art('avatar', r.avatar, () => el('span', 'avatar', [...r.by][0]))!,
          el('span', '', r.by),
        );
        right.append(who);
      }
      const [status, tone] = REQUEST_LABEL[r.status];
      right.append(ds('colony-badge', { tone }, status));
      row.title = [r.title, r.kind === 'tv' ? 'Series' : 'Movie', r.by, this.relative(r.at)]
        .filter(Boolean)
        .join(' — ');
      row.append(this.poster(r.poster), text, right);
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

/** How many of all work, as a ring around the number. */
function ring(good: number, all: number) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('class', 'ring');
  svg.setAttribute('aria-hidden', 'true');
  const share = all ? (good / all) * 100 : 0;
  const arc = (cls: string, from: number, length: number) => {
    const c = document.createElementNS(ns, 'circle');
    for (const [k, v] of Object.entries({
      class: cls,
      cx: 24,
      cy: 24,
      r: 21,
      pathLength: 100,
      transform: 'rotate(-90 24 24)',
      ...(cls ? { 'stroke-dasharray': `${length} 100`, 'stroke-dashoffset': -from } : {}),
    }))
      c.setAttribute(k, String(v));
    svg.append(c);
  };
  arc('', 0, 100);
  if (share > 0) arc('good', 0, share);
  if (all && share < 100) arc('bad', share, 100 - share);
  const t = document.createElementNS(ns, 'text');
  t.setAttribute('x', '24');
  t.setAttribute('y', '24.5');
  t.textContent = `${good}/${all}`;
  svg.append(t);
  return svg;
}

class Indexers extends Base<IndexersData> {
  #testing = false;
  #message: { text: string; bad: boolean } | null = null;

  async #testAll(id: number) {
    const run = this.context?.runAction;
    if (!run || this.#testing) return;
    this.#testing = true;
    this.#message = null;
    this.queue();
    try {
      const r = await run('media.test-indexers', `integration:${id}`);
      if (r.status !== 'cancelled' && r.message)
        this.#message = { text: r.message, bad: r.status !== 'ok' || / failed /.test(r.message) };
    } catch (err) {
      this.#message = { text: (err as Error).message, bad: true };
    }
    this.#testing = false;
    this.queue();
  }

  protected view(d: IndexersData) {
    if (!d.items.length)
      return calm('search', 'c4', 'No indexers yet', `${d.server} has no indexers.`);
    const f = this.context?.format;
    const n = (v: number) => (f ? f.number(v) : String(v));
    const pad = el('div', 'pad');
    const tested = new Map(d.test?.results.map((r) => [r.id, r]));
    const bad = d.items.filter(
      (i) => i.state === 'failing' || (i.state === 'ok' && tested.get(i.id)?.ok === false),
    );
    const on = d.items.filter((i) => i.state !== 'off').length;
    const good = on - bad.length;

    const health = el('div', 'health');
    const words = el('div', 'words');
    const total = (k: 'queries' | 'grabs') => d.items.reduce((sum, i) => sum + (i[k] ?? 0), 0);
    words.append(
      el(
        'span',
        'title',
        !on
          ? 'All switched off'
          : bad.length
            ? `${bad.length} of ${on} failing`
            : `All ${on === 1 ? '' : `${on} `}working`,
      ),
    );
    if (d.items.some((i) => i.queries !== null))
      words.append(
        el('span', 'sub', `${n(total('queries'))} searches · ${n(total('grabs'))} grabs`),
      );
    health.append(ring(good, on), words);
    if (this.context?.runAction && !this.context.readOnly) {
      const b = ds(
        'colony-button',
        { size: 'sm', ...(this.#testing ? { loading: '' } : {}) },
        this.#testing ? 'Testing…' : 'Test all',
      );
      b.addEventListener('click', () => void this.#testAll(d.integrationId));
      health.append(b);
    }
    pad.append(health);

    const list = el('div', 'list tiles');
    // Failing ones first, also those that only failed the test.
    for (const i of [...bad, ...d.items.filter((x) => !bad.includes(x))]) {
      const failing = bad.includes(i);
      const speed = i.responseMs === null ? '' : `${n(i.responseMs)} ms`;
      const stats = [
        i.queries === null ? '' : plural(i.queries, 'query', 'queries'),
        i.grabs === null ? '' : plural(i.grabs, 'grab', 'grabs'),
        speed,
      ].filter(Boolean);
      const failedTest = tested.get(i.id)?.ok === false ? tested.get(i.id)!.message : '';
      const why =
        i.state === 'failing'
          ? `Failing; next try ${this.relative(i.until ?? '') || 'later'}`
          : 'Failed the test';
      const sub = failing
        ? [why, failedTest].filter(Boolean).join(' — ')
        : i.state === 'off'
          ? 'Switched off'
          : speed;
      const tile = el('div', `tile ${i.state === 'off' ? 'off muted' : failing ? 'down' : 'up'}`);
      const text = item(i.name, '', sub);
      text.style.flex = '1';
      if (failing) text.querySelector('.sub')?.classList.add('bad');
      const mark = el('span', 'mark');
      mark.append(
        i.state === 'off'
          ? icon('minus', 14, 'Switched off')
          : failing
            ? icon('alert', 14, 'Failing')
            : icon('check', 14, 'Working'),
      );
      tile.append(mark, text);
      tile.title = [i.name, failing ? sub : '', stats.join(' · ')].filter(Boolean).join(' — ');
      text.removeAttribute('title');
      list.append(tile);
    }
    pad.append(list);

    if (this.#message)
      health.after(el('p', this.#message.bad ? 'fail' : 'summary', this.#message.text));
    return framed(pad);
  }
}

export function register() {
  customElements.define('colony-media-streams', Streams);
  customElements.define('colony-media-history', History);
  customElements.define('colony-media-popular', Popular);
  customElements.define('colony-media-alerts', Alerts);
  customElements.define('colony-media-library', Library);
  customElements.define('colony-media-upcoming', Upcoming);
  customElements.define('colony-media-queue', Queue);
  customElements.define('colony-media-wanted', Wanted);
  customElements.define('colony-media-calendar', Calendar);
  customElements.define('colony-media-torrents', Torrents);
  customElements.define('colony-media-requests', Requests);
  customElements.define('colony-media-indexers', Indexers);
}
