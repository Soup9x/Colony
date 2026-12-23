import type {
  DeviceCell,
  DeviceSectionTarget,
  Json,
  JsonSchemaObject,
  ManifestDeviceColumn,
  ManifestDeviceSection,
  ManifestPage,
  ManifestWidget,
  SearchResult,
  VideoSource,
  WidgetIntegration,
} from '@colony/sdk';
import { videoProblem } from '@colony/sdk';
import type { ModuleManager } from '../modules/manager.js';

/**
 * What enabled modules contribute to the UI: widget types (and their data), pages, search
 * results and integration types. Phase 3 renders them; this is the registry and data path.
 */

/** The signed-in user a provider answers. */
export interface Caller {
  type: 'user';
  id: string;
  role?: 'admin' | 'viewer';
  name?: string;
}

export interface WidgetType extends ManifestWidget {
  /** `<moduleId>.<widgetId>`. */
  key: string;
  moduleId: string;
  /** What the widget picker calls the module, and says it's for. */
  moduleName: string;
  moduleDescription?: string;
  /** The module's frontend bundle that defines `element`. */
  script: string;
}

export interface PageInfo extends ManifestPage {
  key: string;
  moduleId: string;
  script: string;
}

export interface DeviceSectionInfo extends ManifestDeviceSection {
  key: string;
  moduleId: string;
  script: string;
}

export interface DeviceColumnInfo extends ManifestDeviceColumn {
  /** `<moduleId>.<columnId>`. */
  key: string;
  moduleId: string;
}

/** Cells by column key, then device id. */
export type DeviceColumnData = Record<string, Record<number, DeviceCell>>;

export interface IntegrationType {
  key: string;
  moduleId: string;
  id: string;
  name: string;
  icon: string | null;
  configSchema: JsonSchemaObject;
}

export interface SearchHit extends SearchResult {
  moduleId: string;
}

export class ContributionError extends Error {
  constructor(
    readonly code: 'not_found' | 'unavailable' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

export const CONTRIBUTION_LIMITS = {
  widgetTimeoutMs: 15_000,
  searchTimeoutMs: 2_000,
  /** Search waits this long for module providers; slower ones are left out (as you type). */
  searchBudgetMs: 750,
  searchResultsPerModule: 20,
  /** Settings lookups call out (a geocoder, say) while someone waits in a dialog. */
  lookupTimeoutMs: 10_000,
  lookupResults: 20,
  /** The Devices list waits this long for each module's cells; slower ones stay empty. */
  deviceColumnsTimeoutMs: 5_000,
};

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One cell as a module sent it, or null when it isn't one. Unknown fields are dropped. */
export function deviceCell(raw: unknown): DeviceCell | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.text !== 'string') return null;
  const cell: DeviceCell = { text: c.text.slice(0, 60) };
  const m = c.meter as Record<string, unknown> | undefined;
  if (m && typeof m === 'object' && finite(m.value)) {
    cell.meter = { value: m.value };
    for (const k of ['max', 'warn', 'crit'] as const) if (finite(m[k])) cell.meter[k] = m[k];
  }
  if (c.stale === true) cell.stale = true;
  if (typeof c.title === 'string' && c.title) cell.title = c.title.slice(0, 200);
  return cell;
}

/**
 * A provider's answer, kept to the columns it serves and the devices asked about, keyed by
 * column key.
 */
export function deviceCells(
  raw: unknown,
  columns: DeviceColumnInfo[],
  deviceIds: Set<number>,
): DeviceColumnData {
  const out: DeviceColumnData = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, cells] of Object.entries(raw as Record<string, unknown>)) {
    const deviceId = Number(id);
    if (!deviceIds.has(deviceId) || !cells || typeof cells !== 'object') continue;
    for (const col of columns) {
      const cell = deviceCell((cells as Record<string, unknown>)[col.id]);
      if (cell) (out[col.key] ??= {})[deviceId] = cell;
    }
  }
  return out;
}

/** A lookup result as the browser gets it: short strings, a flat value of plain JSON. */
export interface LookupHit {
  label: string;
  detail?: string;
  value: Record<string, string | number | boolean | null>;
}

export class ContributionService {
  constructor(private readonly modules: ModuleManager) {}

  private enabled() {
    return this.modules.list().filter((m) => m.state === 'enabled');
  }

  /** Versioned and content-hashed, so the browser can cache it for good (dev rebuilds too). */
  private script(id: string, version: string) {
    const h = this.modules.get(id)?.sha256.slice(0, 12) ?? '';
    return `/modules/${id}/${version}/frontend.js${h ? `?h=${h}` : ''}`;
  }

  widgets(): WidgetType[] {
    return this.enabled().flatMap((m) =>
      (m.manifest.widgets ?? []).map((w) => ({
        ...w,
        key: `${m.id}.${w.id}`,
        moduleId: m.id,
        moduleName: m.manifest.name,
        ...(m.manifest.description ? { moduleDescription: m.manifest.description } : {}),
        script: this.script(m.id, m.version),
      })),
    );
  }

  pages(): PageInfo[] {
    return this.enabled().flatMap((m) =>
      (m.manifest.pages ?? []).map((p) => ({
        ...p,
        key: `${m.id}.${p.id}`,
        moduleId: m.id,
        script: this.script(m.id, m.version),
      })),
    );
  }

  deviceSections(): DeviceSectionInfo[] {
    return this.enabled().flatMap((m) =>
      (m.manifest.deviceSections ?? []).map((d) => ({
        ...d,
        key: `${m.id}.${d.id}`,
        moduleId: m.id,
        script: this.script(m.id, m.version),
      })),
    );
  }

  deviceColumns(): DeviceColumnInfo[] {
    return this.enabled().flatMap((m) =>
      (m.manifest.deviceColumns ?? []).map((c) => ({
        ...c,
        key: `${m.id}.${c.id}`,
        moduleId: m.id,
      })),
    );
  }

  /**
   * The cells of every module column for these devices: one call per module provider, in
   * parallel. A module that fails or is slow leaves its columns empty (named in `failed`).
   */
  async deviceColumnData(
    devices: DeviceSectionTarget[],
    actor?: Caller,
  ): Promise<{ cells: DeviceColumnData; failed: string[] }> {
    const groups = new Map<string, DeviceColumnInfo[]>();
    for (const c of this.deviceColumns()) {
      const k = `${c.moduleId}\u0000${c.provider}`;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    const ids = new Set(devices.map((d) => d.id));
    const cells: DeviceColumnData = {};
    const failed = new Set<string>();
    await Promise.all(
      [...groups.values()].map(async (cols) => {
        const { moduleId, provider } = cols[0]!;
        try {
          const raw = await this.worker(moduleId).call(
            'deviceColumns',
            { provider, devices, ...(actor ? { actor } : {}) },
            CONTRIBUTION_LIMITS.deviceColumnsTimeoutMs,
          );
          Object.assign(cells, deviceCells(raw, cols, ids));
        } catch {
          failed.add(moduleId);
        }
      }),
    );
    return { cells, failed: [...failed] };
  }

  /**
   * Data for a device section on one device, from its module's provider. Null when the
   * section has no provider.
   */
  async deviceSectionData(
    key: string,
    device: { id: number; typeId: string | null; agentId: string | null },
    actor?: Caller,
    params: Record<string, string> = {},
  ): Promise<unknown> {
    const s = this.deviceSections().find((x) => x.key === key);
    if (!s) throw new ContributionError('not_found', `There's no device section "${key}".`);
    if (!s.provider) return null;
    try {
      return await this.worker(s.moduleId).call(
        'deviceSection',
        { provider: s.provider, device, params, ...(actor ? { actor } : {}) },
        CONTRIBUTION_LIMITS.widgetTimeoutMs,
      );
    } catch (err) {
      throw new ContributionError('failed', (err as Error).message);
    }
  }

  /** Data for a module page (manifest pages[].data), from its module's provider. */
  async pageData(
    key: string,
    viewer: { role: 'admin' | 'viewer'; actor?: Caller },
    params: Record<string, string> = {},
  ): Promise<unknown> {
    const p = this.pages().find((x) => x.key === key);
    if (!p || (p.admin && viewer.role !== 'admin'))
      throw new ContributionError('not_found', `There's no page "${key}".`);
    if (!p.data) return null;
    try {
      return await this.worker(p.moduleId).call(
        'page',
        { provider: p.data.provider, params, ...(viewer.actor ? { actor: viewer.actor } : {}) },
        CONTRIBUTION_LIMITS.widgetTimeoutMs,
      );
    } catch (err) {
      throw new ContributionError('failed', (err as Error).message);
    }
  }

  integrationTypes(): IntegrationType[] {
    return this.enabled().flatMap((m) =>
      (m.manifest.integrationTypes ?? []).map((t) => ({
        key: `${m.id}.${t.id}`,
        moduleId: m.id,
        id: t.id,
        name: t.name,
        icon: t.icon ?? null,
        configSchema: t.configSchema,
      })),
    );
  }

  /** Data for one widget instance, from its module's data provider. */
  async widgetData(
    key: string,
    options: Record<string, Json>,
    ctx: {
      widgetId: string;
      actor?: Caller;
      integration?: WidgetIntegration | null;
      integrations?: WidgetIntegration[];
      params?: Record<string, string>;
    },
  ): Promise<unknown> {
    const w = this.widgets().find((x) => x.key === key);
    if (!w) throw new ContributionError('not_found', `There's no widget type "${key}".`);
    if (!w.data) return null;
    const worker = this.worker(w.moduleId);
    try {
      return await worker.call(
        'widget',
        {
          provider: w.data.provider,
          options,
          widgetId: ctx.widgetId,
          params: ctx.params ?? {},
          ...(ctx.integration ? { integration: ctx.integration } : {}),
          ...(ctx.integrations ? { integrations: ctx.integrations } : {}),
          ...(ctx.actor ? { actor: ctx.actor } : {}),
        },
        CONTRIBUTION_LIMITS.widgetTimeoutMs,
      );
    } catch (err) {
      throw new ContributionError('failed', (err as Error).message);
    }
  }

  /**
   * Where a widget's live video comes from, for one viewer (no `actor`: signed out). The
   * address is checked against what the module may connect to; it stays in the core.
   */
  async widgetVideo(
    key: string,
    options: Record<string, Json>,
    ctx: { widgetId: string; actor?: Caller; integration?: WidgetIntegration | null },
  ): Promise<{
    url: URL;
    caCert?: string;
    allow: string[];
    serverName?: string;
    maxVersion?: 'TLSv1.2';
    username?: string;
    password?: string;
  }> {
    const w = this.widgets().find((x) => x.key === key);
    if (!w?.video) throw new ContributionError('not_found', `"${key}" shows no live video.`);
    let source: Partial<VideoSource> | null;
    try {
      source = (await this.worker(w.moduleId).call(
        'video',
        {
          provider: w.video.provider,
          options,
          widgetId: ctx.widgetId,
          ...(ctx.integration ? { integration: ctx.integration } : {}),
          ...(ctx.actor ? { actor: ctx.actor } : {}),
        },
        CONTRIBUTION_LIMITS.widgetTimeoutMs,
      )) as Partial<VideoSource> | null;
    } catch (err) {
      throw new ContributionError('failed', (err as Error).message);
    }
    const m = this.modules.context(w.moduleId);
    const network = m?.permissions.network ?? [];
    const fixed = network.filter((h) => h !== 'integration' && h !== 'widgets');
    const bound = network.includes('integration') ? (m?.integrationHosts ?? []) : [];
    const problem = videoProblem(source?.url, fixed, bound);
    if (problem) throw new ContributionError('failed', problem);
    const caCert = source!.caCert;
    if (caCert !== undefined && (typeof caCert !== 'string' || caCert.length > 65_536))
      throw new ContributionError('failed', "The module's certificate isn't one.");
    const { serverName, username, password, maxVersion } = source!;
    // They end up in headers.
    // eslint-disable-next-line no-control-regex
    const plain = (v: unknown) => typeof v === 'string' && /^[^\x00-\x1f\x7f"]{0,300}$/.test(v);
    if ([serverName, username, password].some((v) => v !== undefined && !plain(v)))
      throw new ContributionError('failed', "The module's video sign-in can't be used.");
    return {
      url: new URL(source!.url!),
      ...(caCert ? { caCert } : {}),
      ...(serverName ? { serverName } : {}),
      ...(maxVersion === 'TLSv1.2' ? { maxVersion } : {}),
      ...(username !== undefined ? { username } : {}),
      ...(password !== undefined ? { password } : {}),
      allow: [...fixed, ...bound],
    };
  }

  /** Ask every module with search: true; slow or failing modules are skipped. */
  async search(query: string, actor?: Caller): Promise<SearchHit[]> {
    const q = query.trim().slice(0, 200);
    if (!q) return [];
    const providers = this.enabled().filter(
      (m) => m.manifest.search && m.run.capabilities?.search && m.run.state === 'running',
    );
    const results = await Promise.all(
      providers.map(async (m) => {
        try {
          const r = await Promise.race([
            this.worker(m.id).call(
              'search',
              { query: q, ...(actor ? { actor } : {}) },
              CONTRIBUTION_LIMITS.searchTimeoutMs,
            ),
            new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), CONTRIBUTION_LIMITS.searchBudgetMs).unref(),
            ),
          ]);
          if (!Array.isArray(r)) return [];
          return r
            .filter(
              (x): x is SearchResult =>
                !!x && typeof x === 'object' && typeof (x as SearchResult).title === 'string',
            )
            .slice(0, CONTRIBUTION_LIMITS.searchResultsPerModule)
            .map((x) => ({
              title: x.title.slice(0, 200),
              ...(typeof x.subtitle === 'string' ? { subtitle: x.subtitle.slice(0, 200) } : {}),
              ...(typeof x.icon === 'string' ? { icon: x.icon } : {}),
              // Only same-origin paths or http(s) links; never javascript: and friends.
              ...(typeof x.href === 'string' && /^(\/(?!\/)|https?:\/\/)/i.test(x.href)
                ? { href: x.href }
                : {}),
              ...(typeof x.actionId === 'string'
                ? { actionId: x.actionId.includes('.') ? x.actionId : `${m.id}.${x.actionId}` }
                : {}),
              ...(typeof x.actionId === 'string' &&
              x.params &&
              typeof x.params === 'object' &&
              !Array.isArray(x.params) &&
              JSON.stringify(x.params).length <= 4096
                ? { params: x.params }
                : {}),
              ...(typeof x.actionId === 'string' && typeof x.target === 'string'
                ? { target: x.target.slice(0, 220) }
                : {}),
              moduleId: m.id,
            }));
        } catch {
          return [];
        }
      }),
    );
    return results.flat();
  }

  /** Check an integration's settings with its module (used by the integrations UI). */
  async testIntegration(
    key: string,
    config: Record<string, Json>,
    secrets: Record<string, string>,
  ): Promise<{ state: string; reason?: string }> {
    const t = this.integrationTypes().find((x) => x.key === key);
    if (!t) throw new ContributionError('not_found', `There's no integration type "${key}".`);
    try {
      return (await this.worker(t.moduleId).call(
        'integrationTest',
        { type: t.id, config, secrets },
        30_000,
      )) as { state: string; reason?: string };
    } catch (err) {
      return { state: 'down', reason: (err as Error).message };
    }
  }

  /** A module's settings lookup (`<module>.<name>`, from `x-colony-lookup`). */
  async lookup(key: string, query: string, actor?: Caller): Promise<LookupHit[]> {
    const [moduleId, name] = key.split('.') as [string, string];
    const m = this.enabled().find((x) => x.id === moduleId);
    if (!m || !m.run.capabilities?.lookups?.includes(name)) {
      throw new ContributionError('not_found', `There's no settings lookup "${key}".`);
    }
    const q = query.trim().slice(0, 200);
    if (q.length < 2) return [];
    let r: unknown;
    try {
      r = await this.worker(m.id).call(
        'lookup',
        { name, query: q, ...(actor ? { actor } : {}) },
        CONTRIBUTION_LIMITS.lookupTimeoutMs,
      );
    } catch (err) {
      throw new ContributionError('failed', (err as Error).message);
    }
    if (!Array.isArray(r)) return [];
    const plain = (v: unknown): v is string | number | boolean | null =>
      v === null ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v)) ||
      (typeof v === 'string' && v.length <= 1000);
    return r
      .filter(
        (x): x is { label: string; detail?: unknown; value: Record<string, unknown> } =>
          !!x &&
          typeof x === 'object' &&
          typeof (x as { label?: unknown }).label === 'string' &&
          !!(x as { value?: unknown }).value &&
          typeof (x as { value?: unknown }).value === 'object' &&
          !Array.isArray((x as { value?: unknown }).value),
      )
      .slice(0, CONTRIBUTION_LIMITS.lookupResults)
      .map((x) => ({
        label: x.label.slice(0, 200),
        ...(typeof x.detail === 'string' ? { detail: x.detail.slice(0, 200) } : {}),
        value: Object.fromEntries(
          Object.entries(x.value)
            .filter(([k, v]) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k) && plain(v))
            .slice(0, 20),
        ) as LookupHit['value'],
      }));
  }

  private worker(id: string) {
    const w = this.modules.supervisor.worker(id);
    if (!w) throw new ContributionError('unavailable', `The ${id} module isn't running.`);
    return w;
  }
}
