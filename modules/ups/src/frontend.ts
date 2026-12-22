import type { ElementContext, PageElementContext } from '@colony/sdk';
import type {
  DeviceData,
  EntryView,
  History,
  HistoryData,
  PageData,
  StatusData,
} from './backend.ts';
import { STATE_LABEL, runtime, type UnitView } from './units.ts';

/**
 * UPS in the browser: one UPS's state and numbers, a history chart, a device section with
 * the UPSes a device reads or runs on, and the page where an admin adds them. Built from design-system elements (<colony-status>,
 * <colony-chart>) and tokens; text goes in through textContent.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow: hidden; }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); margin: 0; }
  .head { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .name { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .state { margin-left: auto; flex: none; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; }
  .state.onBattery { color: var(--colony-color-degraded); }
  .state.lowBattery { color: var(--colony-color-down); }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-1) var(--colony-space-5);
    font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; min-width: 0; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; white-space: nowrap; }
  .bar { height: 4px; border-radius: 2px; background: var(--colony-color-border); overflow: hidden; flex: none; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--colony-color-up); }
  .bar.onBattery i { background: var(--colony-color-degraded); }
  .bar.lowBattery i { background: var(--colony-color-down); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.warn { color: var(--colony-color-degraded); }
  .note.error { color: var(--colony-color-down); }
  .chart { display: block; }
  .unit { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .unit + .unit { border-top: 1px solid var(--colony-color-border); padding-top: var(--colony-space-3); }
  h4 { margin: 0; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-3); padding: var(--colony-space-4); max-width: 960px; }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .list { display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .buttons { display: flex; gap: var(--colony-space-2); align-items: center; }
  .fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr)); gap: var(--colony-space-3); }
  .field { display: flex; flex-direction: column; gap: var(--colony-space-1); font-size: var(--colony-text-xs);
    color: var(--colony-color-text-muted); min-width: 0; }
  [hidden] { display: none !important; }
  input:not([type=checkbox]), select { font: inherit; font-size: var(--colony-text-sm); color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); min-width: 0; }
  input:focus-visible, select:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  legend { padding: 0; margin-bottom: var(--colony-space-1); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .checks { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4); max-height: 160px; overflow-y: auto; }
  .checks label { display: flex; align-items: center; gap: var(--colony-space-2); }
  .checks input { accent-color: var(--colony-color-accent); }
`;

const fixed = (v: number | null, unit: string, digits = 0) =>
  v === null ? '—' : `${v.toFixed(digits)}${unit}`;

function number(label: string, value: string) {
  const n = el('div', 'n');
  n.append(el('span', 'l', label), el('span', 'v', value));
  return n;
}

function head(u: UnitView) {
  const box = el('div', 'head');
  const dot = document.createElement('colony-status');
  dot.setAttribute(
    'state',
    u.state === 'online'
      ? 'up'
      : u.state === 'onBattery'
        ? 'degraded'
        : u.state === 'lowBattery'
          ? 'down'
          : 'unknown',
  );
  dot.setAttribute('variant', 'dot');
  if (u.state !== 'online') dot.setAttribute('reason', STATE_LABEL[u.state]);
  box.append(
    dot,
    el('span', 'name', u.title),
    el('span', `state ${u.state}`, STATE_LABEL[u.state]),
  );
  box.title = [u.model, u.flags.join(' ')].filter(Boolean).join(' — ');
  return box;
}

/** The numbers of a UPS, and what there is to say about it. */
function body(u: UnitView, ctx: ElementContext | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  const numbers = el('div', 'numbers');
  numbers.append(
    number('Charge', fixed(u.chargePct, '%')),
    number('Runtime', runtime(u.runtimeSec)),
  );
  out.push(numbers);
  const facts = [
    u.loadPct === null ? '' : `Load ${fixed(u.loadPct, '%')}`,
    u.powerW === null ? '' : fixed(u.powerW, ' W'),
    u.inputV === null ? '' : `Input ${fixed(u.inputV, ' V')}`,
  ].filter(Boolean);
  const bar = el('div', `bar ${u.state}`);
  const fill = el('i');
  fill.style.width = `${Math.round(u.chargePct ?? 0)}%`;
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Battery charge');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(Math.round(u.chargePct ?? 0)));
  bar.append(fill);
  out.push(bar);
  if (facts.length) out.push(el('p', 'note', facts.join(' · ')));
  if (u.batterySince && u.state !== 'online') {
    const since = ctx?.format ? ctx.format.relative(u.batterySince) : '';
    out.push(
      el(
        'p',
        `note ${u.state === 'lowBattery' ? 'error' : 'warn'}`,
        `On battery since ${since}`.trim(),
      ),
    );
  }
  if (u.state === 'unknown')
    out.push(el('p', 'note warn', 'The UPS daemon has lost contact with this UPS.'));
  if (u.replaceBattery) out.push(el('p', 'note warn', 'The UPS asks for a new battery.'));
  if (u.error) out.push(el('p', 'note error', `This is the last reading. ${u.error}`));
  else if (!u.online)
    out.push(el('p', 'note warn', `The agent on ${u.host} is offline; this is the last reading.`));
  if (u.powers.length) out.push(el('p', 'note', `Powers ${u.powers.join(', ')}`));
  return out;
}

function chart(hist: History | null, height: number): HTMLElement {
  if (!hist || hist.x.length < 2) return el('p', 'note', 'History builds up as the agent reports.');
  const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
  c.className = 'chart';
  c.setAttribute('height', String(height));
  c.data = {
    x: hist.x,
    series: [
      { label: 'Charge', values: hist.charge, unit: '%' },
      { label: 'Load', values: hist.load, unit: '%' },
    ],
  };
  return c;
}

function nothing(d: StatusData, wanted: unknown): HTMLElement {
  const w = d.waiting[0];
  if (!w)
    return el('p', 'empty', wanted ? 'That UPS is gone.' : 'No UPS yet. Add one on the UPS page.');
  return el('p', 'empty', w.error ? `${w.name}: ${w.error}` : `${w.name}: waiting for a reading…`);
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D, C extends ElementContext = ElementContext> extends HTMLElement {
  #data: D | null = null;
  #options: Record<string, unknown> = {};
  #context: C | null = null;
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get options() {
    return this.#options;
  }
  set options(v: Record<string, unknown>) {
    this.#options = v ?? {};
    this.queue();
  }
  get context(): C | null {
    return this.#context;
  }
  set context(v: C | null) {
    this.#context = v;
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
      this.render();
    });
  }
  protected render() {
    const style = el('style');
    style.textContent = CSS;
    this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
  }
  protected view(_d: D): Node[] {
    return [];
  }
}

class Status extends Base<StatusData> {
  protected override view(d: StatusData) {
    if (!d.unit) return [nothing(d, this.options.unit)];
    const pad = el('div', 'pad');
    pad.append(head(d.unit), ...body(d.unit, this.context));
    return [pad];
  }
}

class HistoryChart extends Base<HistoryData> {
  protected override view(d: HistoryData) {
    if (!d.unit) return [nothing(d, this.options.unit)];
    const pad = el('div', 'pad');
    // What the widget has left under its header; the chart's legend sits below the plot.
    const height = Math.max(70, Math.floor((this.clientHeight || 220) - 76));
    pad.append(head(d.unit), chart(d.history, height));
    return [pad];
  }
}

/** On a device page: the UPSes it reads or runs on, then the first one's last 24 hours. */
class Device extends Base<DeviceData> {
  protected override view(d: DeviceData) {
    if (!d.units.length) {
      return [
        d.error
          ? el('p', 'empty', `The agent found no UPS: ${d.error}`)
          : el('p', 'empty', 'No UPS is set to power or be read by this device. See the UPS page.'),
      ];
    }
    const pad = el('div', 'pad');
    for (const u of d.units) {
      const box = el('div', 'unit');
      box.append(head(u), ...body(u, this.context));
      if (u.model)
        box.append(el('p', 'note', `${u.model} (${u.source === 'nut' ? 'NUT' : 'apcupsd'})`));
      pad.append(box);
    }
    pad.append(el('h4', '', 'Last 24 hours'), chart(d.history, 180));
    return [pad];
  }
}

const SOURCE = { nut: 'NUT', apcupsd: 'apcupsd' } as const;
const PORT = { nut: 3493, apcupsd: 3551 } as const;

/** "Read by jump-1 from NUT at nas:3493 (rack)". */
function where(e: EntryView): string {
  const at = e.address ? ` at ${e.address}` : ' on that device';
  return `Read by ${e.reader} from ${SOURCE[e.source]}${at}${e.unit ? ` (${e.unit})` : ''}`;
}

function button(text: string, variant: string, onClick?: () => void) {
  const b = el('colony-button' as 'button', '', text);
  b.setAttribute('variant', variant);
  b.setAttribute('type', onClick ? 'button' : 'submit');
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function field(label: string, input: HTMLElement) {
  const l = el('label', 'field', label);
  l.append(input);
  return l;
}

/**
 * The UPS page. Its form is built once and kept: the list below it is redrawn whenever new
 * data arrives, and that mustn't wipe what someone is typing.
 */
class Page extends Base<PageData, PageElementContext> {
  #built = false;
  #open = false;
  #editing: string | null = null;
  /** Ticked devices, kept apart from the boxes: those are redrawn with new data. */
  #powers = new Set<number>();
  #list = el('div', 'list');
  #add = button('Add UPS', 'primary', () => this.#edit(null));
  #form = el('form', 'card');
  #heading = el('h3');
  #name = el('input');
  #reader = el('select');
  #source = el('select');
  #address = el('input');
  #unit = el('input');
  #unitField = field('Name on the NUT server', this.#unit);
  #checks = el('div', 'checks');
  #blocked = el('p', 'note warn');
  #submit = button('Add', 'primary');
  #message = el('p', 'note');
  #shown = '';

  protected override render() {
    if (!this.#built) this.#build();
    const admin = !!this.context?.runAction && !this.context.readOnly;
    this.#add.hidden = !admin || this.#open;
    this.#form.hidden = !admin || !this.#open;
    this.#choices();
    this.#list.replaceChildren(...this.#content(admin));
  }

  #build() {
    this.#built = true;
    const style = el('style');
    style.textContent = CSS;
    const page = el('div', 'page');
    const top = el('div', 'head');
    const title = el('h2', 'name', 'UPS');
    title.style.flex = '1';
    top.append(title, this.#add);

    this.#name.required = true;
    this.#name.maxLength = 60;
    this.#name.placeholder = 'Rack UPS';
    this.#reader.required = true;
    for (const s of ['nut', 'apcupsd'] as const) {
      const o = el('option', '', SOURCE[s]);
      o.value = s;
      this.#source.append(o);
    }
    this.#address.maxLength = 260;
    this.#address.setAttribute('autocapitalize', 'off');
    this.#unit.maxLength = 64;
    this.#unit.placeholder = 'Only if it has several';
    this.#unit.setAttribute('autocapitalize', 'off');
    this.#source.addEventListener('change', () => this.#adapt());
    this.#reader.addEventListener('change', () => this.#adapt());
    const powers = el('fieldset');
    powers.append(el('legend', '', 'Devices it powers (named in alerts)'), this.#checks);
    const fields = el('div', 'fields');
    fields.append(
      field('Name', this.#name),
      field('Read by', this.#reader),
      field('Program that watches it', this.#source),
      field('Address of that program', this.#address),
      this.#unitField,
    );
    const buttons = el('div', 'buttons');
    buttons.append(
      this.#submit,
      button('Cancel', 'ghost', () => this.#close()),
    );
    this.#form.append(
      this.#heading,
      fields,
      this.#blocked,
      el(
        'p',
        'note',
        'Leave the address empty if NUT or apcupsd runs on the device that reads it. One device can read several UPSes.',
      ),
      powers,
      buttons,
    );
    this.#form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.#save();
    });
    page.append(
      top,
      el(
        'p',
        'note',
        'Add each UPS once and choose one device to read it from NUT or apcupsd. No other device is involved.',
      ),
      this.#form,
      this.#message,
      this.#list,
    );
    this.root.replaceChildren(style, page);
  }

  /** Devices to choose from. Redrawn only when they change, so an open list stays open. */
  #choices() {
    const d = this.data;
    if (!d) return;
    const key = JSON.stringify([d.readers, d.devices]);
    if (key === this.#shown) return;
    this.#shown = key;
    const chosen = this.#reader.value;
    const none = el('option', '', d.readers.length ? 'Choose a device' : 'No device has an agent');
    none.value = '';
    this.#reader.replaceChildren(
      none,
      ...d.readers.map((r) => {
        const o = el('option', '', r.online ? r.name : `${r.name} (offline)`);
        o.value = r.id;
        return o;
      }),
    );
    this.#reader.value = d.readers.some((r) => r.id === chosen) ? chosen : '';
    this.#checks.replaceChildren(
      ...d.devices.map((dev) => {
        const l = el('label');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = this.#powers.has(dev.id);
        box.addEventListener('change', () => {
          if (box.checked) this.#powers.add(dev.id);
          else this.#powers.delete(dev.id);
        });
        l.append(box, el('span', '', dev.name));
        return l;
      }),
    );
    if (!d.devices.length) this.#checks.append(el('span', 'note', 'No devices yet.'));
    this.#adapt();
  }

  /** What depends on the chosen program and device. */
  #adapt() {
    const source = this.#source.value as keyof typeof PORT;
    this.#unitField.hidden = source !== 'nut';
    this.#address.placeholder = `Empty, or like nas:${PORT[source]}`;
    const r = this.data?.readers.find((x) => x.id === this.#reader.value);
    this.#blocked.textContent = r?.blocked ?? '';
    this.#blocked.hidden = !r?.blocked;
  }

  #edit(e: EntryView | null) {
    this.#open = true;
    this.#editing = e?.id ?? null;
    this.#powers = new Set(e?.powers ?? []);
    this.#shown = '';
    this.#choices();
    this.#heading.textContent = e ? `Change ${e.name}` : 'Add a UPS';
    this.#name.value = e?.name ?? '';
    this.#reader.value = e?.agentId ?? '';
    this.#source.value = e?.source ?? 'nut';
    this.#address.value = e?.address ?? '';
    this.#unit.value = e?.unit ?? '';
    this.#submit.textContent = e ? 'Save' : 'Add';
    // Replacing its text took out the hidden button that makes Enter submit: put it back.
    this.#submit.setAttribute('type', 'submit');
    this.#say('');
    this.#adapt();
    this.render();
    this.#name.focus();
  }

  #close() {
    this.#open = false;
    this.#editing = null;
    this.render();
  }

  #say(text: string, error = false) {
    this.#message.className = error ? 'note error' : 'note';
    this.#message.setAttribute('role', error ? 'alert' : 'status');
    this.#message.textContent = text;
  }

  async #run(action: string, params: Record<string, unknown>): Promise<boolean> {
    const run = this.context?.runAction;
    if (!run) return false;
    try {
      const r = await run(`ups.${action}`, null, params);
      if (r.status === 'cancelled') return false;
      this.#say(r.message ?? 'Done.');
      this.context?.refresh?.();
      return true;
    } catch (err) {
      this.#say((err as Error).message, true);
      return false;
    }
  }

  async #save() {
    const params = {
      name: this.#name.value.trim(),
      agentId: this.#reader.value,
      source: this.#source.value,
      address: this.#address.value.trim(),
      unit: this.#source.value === 'nut' ? this.#unit.value.trim() : '',
      powers: [...this.#powers],
    };
    if (!params.name || !params.agentId) return;
    this.#submit.setAttribute('loading', '');
    const ok = this.#editing
      ? await this.#run('update', { id: this.#editing, ...params })
      : await this.#run('add', params);
    this.#submit.removeAttribute('loading');
    if (ok) this.#close();
  }

  #content(admin: boolean): Node[] {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const out: Node[] = d.entries.map((e) => this.#card(e, admin));
    for (const u of d.found) {
      const card = el('div', 'card');
      card.append(
        head(u),
        ...body(u, this.context),
        el('p', 'note', `Found by ${u.host}, where reading its own UPS was turned on.`),
      );
      out.push(card);
    }
    if (!out.length)
      out.push(
        el(
          'p',
          'empty',
          admin ? 'No UPS yet. Add the first one.' : 'No UPS yet. An admin can add one here.',
        ),
      );
    return out;
  }

  #card(e: EntryView, admin: boolean) {
    const card = el('div', 'card');
    if (e.view) card.append(head(e.view), ...body(e.view, this.context));
    else {
      card.append(
        el('span', 'name', e.name),
        e.problem ? el('p', 'note error', e.problem) : el('p', 'note', 'Waiting for a reading…'),
      );
    }
    card.append(el('p', 'note', [e.view?.model, where(e)].filter(Boolean).join(' · ')));
    if (admin) {
      const buttons = el('div', 'buttons');
      const edit = button('Edit', 'ghost', () => this.#edit(e));
      const remove = button('Remove', 'danger', () => {
        if (this.#editing === e.id) this.#close();
        void this.#run('remove', { id: e.id });
      });
      for (const b of [edit, remove]) b.setAttribute('size', 'sm');
      buttons.append(edit, remove);
      card.append(buttons);
    }
    return card;
  }
}

export function register() {
  customElements.define('colony-ups-page', Page);
  customElements.define('colony-ups-status', Status);
  customElements.define('colony-ups-history', HistoryChart);
  customElements.define('colony-ups-device', Device);
}
