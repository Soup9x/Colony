/**
 * Shared styles. Everything comes from the theme's tokens, except the eight colors a person
 * can give an item: they mean something to that person ("work is blue"), and match the ones
 * the item gets in Google Calendar, so they don't change with the theme. They're only used for
 * marks and faint backgrounds; text keeps the theme's colors.
 */
export const BASE = `
  :host { display: block; width: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); line-height: 1.4;
    --p-red: #e5484d; --p-orange: #f5793b; --p-yellow: #e2b203; --p-green: #2f9e62; --p-blue: #1f9fdc;
    --p-indigo: #5b6ee1; --p-purple: #a04fc7; --p-pink: #e77f8f;
    --c: var(--colony-color-accent);
    --soft: color-mix(in srgb, var(--colony-color-text) 72%, transparent);
    --hover: color-mix(in srgb, var(--colony-color-text) 7%, transparent);
    --line: color-mix(in srgb, var(--colony-color-text) 10%, transparent); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  h2, h3, p { margin: 0; }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
    outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  svg { flex: none; display: block; }
  .soft { color: var(--soft); }
  .xs { font-size: var(--colony-text-xs); }
  .clip { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ib { width: 30px; height: 30px; display: inline-grid; place-items: center; border-radius: var(--colony-radius);
    color: var(--soft); flex: none; transition: background var(--colony-motion-fast), color var(--colony-motion-fast); }
  .ib:hover { background: var(--hover); color: var(--colony-color-text); }
  .scroll { overflow-y: auto; min-height: 0; }
  .notice { font-size: var(--colony-text-xs); padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius);
    background: color-mix(in srgb, var(--colony-color-up) 14%, transparent); }
  .notice.bad { background: color-mix(in srgb, var(--colony-color-down) 16%, transparent); }
  .empty { display: grid; place-items: center; align-content: center; gap: var(--colony-space-2); text-align: center; color: var(--soft);
    padding: var(--colony-space-4); height: 100%; }
  .empty svg { opacity: 0.55; }

  /* Quick add */
  .add { display: flex; align-items: center; gap: var(--colony-space-2); padding: 0 var(--colony-space-1) 0 var(--colony-space-3); min-height: 38px;
    border-radius: var(--colony-radius-pill); border: 1px solid var(--line); background: color-mix(in srgb, var(--colony-color-text) 4%, transparent);
    transition: border-color var(--colony-motion-fast), box-shadow var(--colony-motion-fast); color: var(--soft); }
  .add:focus-within { border-color: var(--colony-color-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--colony-color-accent) 18%, transparent); }
  .add input { all: unset; flex: 1; min-width: 0; color: var(--colony-color-text); font-size: var(--colony-text-sm); line-height: 36px; }
  .add input::placeholder { color: var(--soft); opacity: 0.85; }
  .add button { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; background: var(--colony-color-accent);
    color: var(--colony-color-accent-contrast); flex: none; }
  .add button[disabled] { visibility: hidden; }
  .read { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-2); padding: 0 var(--colony-space-3); font-size: var(--colony-text-xs); }
  .read span { display: inline-flex; align-items: center; gap: 4px; color: var(--colony-color-accent-text); }

  /* Reminders that went off */
  .due { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .bell { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2) var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); background: color-mix(in srgb, var(--colony-color-accent) 15%, transparent);
    border: 1px solid color-mix(in srgb, var(--colony-color-accent) 40%, transparent); }
  .bell > svg { color: var(--colony-color-accent-text); transform-origin: 50% 10%; animation: swing 1.6s var(--colony-ease) 2; }
  @keyframes swing { 0%, 60%, 100% { transform: none; } 10%, 30% { transform: rotate(13deg); } 20%, 40% { transform: rotate(-13deg); } }
  .bell .what { flex: 1 1 110px; min-width: 0; }
  .bell .what b { display: block; font-weight: var(--colony-weight-bold); overflow-wrap: anywhere; }
  .mini { padding: 4px 10px; border-radius: var(--colony-radius-pill); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    background: color-mix(in srgb, var(--colony-color-text) 10%, transparent); white-space: nowrap; }
  .mini:hover { background: color-mix(in srgb, var(--colony-color-text) 17%, transparent); }
  .mini.main { background: var(--colony-color-accent); color: var(--colony-color-accent-contrast); }
  .acts { display: flex; flex-wrap: wrap; gap: var(--colony-space-1); align-items: center; }

  /* To-dos */
  .group { display: flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold);
    color: var(--soft); padding: var(--colony-space-3) var(--colony-space-2) var(--colony-space-1); }
  .group:first-child { padding-top: 0; }
  .group.late { color: var(--colony-color-down); }
  .group i { font-style: normal; font-weight: var(--colony-weight-medium); opacity: 0.8; }
  .task.plain, .entry.task-entry.plain, .chip.todo.plain, .ev.plain, .dots .plain { --c: color-mix(in srgb, var(--colony-color-text) 48%, transparent); }
  .task { display: flex; align-items: flex-start; gap: var(--colony-space-2); border-radius: var(--colony-radius); padding: 5px var(--colony-space-2); }
  .task:hover { background: var(--hover); }
  .tick { width: 20px; height: 20px; margin-top: 1px; border-radius: 50%; border: 2px solid var(--c); display: grid; place-items: center; flex: none;
    color: transparent; background: color-mix(in srgb, var(--c) 10%, transparent); transition: background var(--colony-motion-normal), transform var(--colony-motion-normal); }
  .tick:hover { background: color-mix(in srgb, var(--c) 32%, transparent); }
  .tick[aria-checked='true'] { background: var(--c); color: var(--colony-color-surface); transform: scale(1.06); }
  .task .open { flex: 1; min-width: 0; }
  .task .name { overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .task.done .name { text-decoration: line-through; color: var(--soft); }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 1px var(--colony-space-2); font-size: var(--colony-text-xs); color: var(--soft); }
  .meta span { display: inline-flex; align-items: center; gap: 3px; }
  .meta .late { color: var(--colony-color-down); }
  .ring { transform: rotate(-90deg); }
  .ring circle { fill: none; stroke-width: 4; }
  .ring .track { stroke: color-mix(in srgb, var(--colony-color-text) 12%, transparent); }
  .ring .value { stroke: var(--colony-color-accent); stroke-linecap: round; transition: stroke-dasharray var(--colony-motion-slow); }

  /* Things on a day */
  .entry { display: flex; align-items: stretch; gap: var(--colony-space-3); width: 100%; padding: 6px var(--colony-space-2); border-radius: var(--colony-radius); }
  .entry:hover { background: var(--hover); }
  .entry .bar { width: 4px; border-radius: 2px; background: var(--c); flex: none; }
  .entry.task-entry .bar { background: transparent; border: 2px solid var(--c); width: 12px; height: 12px; border-radius: 50%; align-self: center; margin-inline: -4px; }
  .entry.task-entry.done .bar { background: var(--c); }
  .entry .name { overflow-wrap: anywhere; font-weight: var(--colony-weight-medium); }
  .entry.over { opacity: 0.55; }
  .entry.done .name { text-decoration: line-through; font-weight: inherit; color: var(--soft); }
  .now { color: var(--colony-color-accent-text) !important; font-weight: var(--colony-weight-bold); }

  /* Month */
  .month { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); grid-template-rows: auto; grid-auto-rows: minmax(0, 1fr); min-height: 0; }
  .wd { text-align: center; font-size: var(--colony-text-xs); color: var(--soft); padding-bottom: var(--colony-space-1); font-weight: var(--colony-weight-medium); }
  .cell { position: relative; display: flex; flex-direction: column; gap: 2px; min-width: 0; min-height: 0; overflow: hidden; padding: 3px 0;
    border-top: 1px solid var(--line); cursor: pointer; }
  .cell:hover { background: var(--hover); }
  .cell.off .num, .cell.off .chip, .cell.off .dots { opacity: 0.42; }
  .cell.picked { background: color-mix(in srgb, var(--colony-color-accent) 9%, transparent); }
  .num { all: unset; box-sizing: border-box; cursor: pointer; align-self: center; min-width: 24px; height: 24px; padding: 0 4px; border-radius: 12px; display: grid; place-items: center;
    font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; flex: none; }
  .num:focus-visible { outline: 2px solid var(--colony-color-focus); }
  .today .num { background: var(--colony-color-accent); color: var(--colony-color-accent-contrast); font-weight: var(--colony-weight-bold); }
  .chip { display: flex; align-items: center; gap: 4px; margin: 0 3px; padding: 0 5px; height: 19px; flex: none; border-radius: 5px; font-size: 11px; min-width: 0;
    background: color-mix(in srgb, var(--c) 24%, transparent); }
  .chip:hover { background: color-mix(in srgb, var(--c) 38%, transparent); }
  .chip.timed { background: transparent; }
  .chip.timed:hover { background: var(--hover); }
  .chip.timed::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--c); flex: none; }
  .chip.todo::before { background: transparent; border: 1.5px solid var(--c); content: ''; width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .chip.todo.done::before { background: var(--c); }
  .chip.done span { text-decoration: line-through; opacity: 0.65; }
  .chip span { overflow: hidden; white-space: nowrap; text-overflow: clip; }
  .chip.from { margin-left: 0; padding-left: 8px; border-top-left-radius: 0; border-bottom-left-radius: 0; }
  .chip.to { margin-right: 0; border-top-right-radius: 0; border-bottom-right-radius: 0; }
  .more { font-size: 10.5px; color: var(--soft); padding: 0 8px; flex: none; line-height: 14px; }
  .dots { display: flex; justify-content: center; gap: 3px; min-height: 5px; }
  .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--c); }

  /* Notes */
  .notes { columns: 190px; column-gap: var(--colony-space-3); }
  .note { display: block; width: 100%; break-inside: avoid; margin-bottom: var(--colony-space-3); padding: var(--colony-space-3); border-radius: var(--colony-radius);
    background: color-mix(in srgb, var(--c) 17%, var(--colony-color-surface)); border-top: 3px solid var(--c); overflow-wrap: anywhere; position: relative;
    transition: transform var(--colony-motion-fast), box-shadow var(--colony-motion-fast); }
  .note.plain { --c: var(--p-yellow); }
  .note:hover { transform: translateY(-1px); box-shadow: var(--colony-shadow); }
  .note b { display: block; font-weight: var(--colony-weight-bold); margin-bottom: 2px; }
  .note .body { white-space: pre-wrap; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 9; overflow: hidden; }
  .note .foot { display: flex; gap: var(--colony-space-2); align-items: center; margin-top: var(--colony-space-2); color: var(--soft); font-size: 11px; }
  @media (prefers-reduced-motion: reduce) { .bell > svg { animation: none; } .note:hover { transform: none; } }
`;

export const FORM = `
  .form {
  form { display: flex; flex-direction: column; gap: var(--colony-space-4); }
  .f { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .line > .f { flex: 1 1 130px; }
  .f > .l { font-size: var(--colony-text-xs); color: var(--soft); font-weight: var(--colony-weight-medium); }
  .line { display: flex; flex-wrap: wrap; gap: var(--colony-space-3); align-items: flex-end; }
  input:not([type='checkbox']), select, textarea { font: inherit; font-size: var(--colony-text-sm); color: var(--colony-color-text); background: var(--colony-color-surface-raised);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: 0 var(--colony-space-3); min-height: 36px; width: 100%; min-width: 0; }
  textarea { padding: var(--colony-space-2) var(--colony-space-3); min-height: 74px; resize: vertical; line-height: 1.5; }
  input.big { font-size: var(--colony-text-lg); min-height: 44px; font-weight: var(--colony-weight-medium); }
  input[type='number'] { width: 76px; }
  .seg { display: inline-flex; align-self: flex-start; padding: 3px; gap: 2px; border-radius: var(--colony-radius); background: color-mix(in srgb, var(--colony-color-text) 7%, transparent); }
  .seg button { padding: 5px var(--colony-space-3); border-radius: calc(var(--colony-radius) - 2px); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--soft); white-space: nowrap; text-align: center; }
  .seg button:hover { color: var(--colony-color-text); }
  .seg button[aria-pressed='true'] { background: var(--colony-color-surface); color: var(--colony-color-text); box-shadow: var(--colony-shadow); }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .tags button { padding: 5px 11px; border-radius: var(--colony-radius-pill); font-size: var(--colony-text-xs); border: 1px solid var(--colony-color-border); color: var(--soft); }
  .tags button:hover { border-color: var(--colony-color-text-faint); }
  .tags button[aria-pressed='true'] { background: color-mix(in srgb, var(--colony-color-accent) 20%, transparent); border-color: var(--colony-color-accent); color: var(--colony-color-text); }
  .colors { display: flex; flex-wrap: wrap; gap: 8px; }
  .colors button { width: 24px; height: 24px; border-radius: 50%; background: var(--c); display: grid; place-items: center; color: var(--colony-color-surface); }
  .colors button.none { background: transparent; border: 2px dashed var(--colony-color-border); color: var(--colony-color-text); }
  .colors button[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--colony-color-surface), 0 0 0 4px var(--c); }
  .colors button.none[aria-pressed='true'] { box-shadow: none; border: 2px solid var(--colony-color-text); }
  .sw { display: flex; gap: var(--colony-space-3); align-items: flex-start; cursor: pointer; }
  .sw input { width: 17px; height: 17px; margin: 1px 0 0; accent-color: var(--colony-color-accent); flex: none; }
  &.foot { display: flex; gap: var(--colony-space-2); align-items: center; width: 100%; }
  &.foot .sp { flex: 1; }
  .err { color: var(--colony-color-down); font-size: var(--colony-text-xs); }
  .step { display: flex; flex-direction: column; gap: var(--colony-space-2); padding-left: 36px; position: relative; }
  .step::before { content: attr(data-n); position: absolute; left: 0; top: 0; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center;
    font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold); background: color-mix(in srgb, var(--colony-color-accent) 20%, transparent); }
  .copy { display: flex; align-items: center; gap: var(--colony-space-2); padding: var(--colony-space-2) var(--colony-space-3); background: var(--colony-color-surface-raised); border-radius: var(--colony-radius); }
  code { font-family: var(--colony-font-mono); font-size: var(--colony-text-xs); overflow-wrap: anywhere; flex: 1; }
  a { color: var(--colony-color-accent-text); }
  .block { display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .block + .block { border-top: 1px solid var(--line); padding-top: var(--colony-space-4); margin-top: var(--colony-space-5); }
  .line.mid { align-items: center; }
  .block h3 { font-size: var(--colony-text-md); }
  .dot { width: 11px; height: 11px; border-radius: 3px; background: var(--c); flex: none; margin-top: 4px; }
  }
`;
