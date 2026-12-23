import type { AttentionEntry, AttentionItem, AttentionList } from '@colony/sdk';
import type { AgentService } from '../agents/service.js';
import type { ModuleManager } from '../modules/manager.js';
import type { AlertService } from './alerts.js';
import type { EventBus } from './events.js';
import type { IntegrationService } from './integrations.js';
import type { NotifyService } from './notify.js';
import type { RolledUp, StatusService } from './status.js';

/**
 * What needs a person now (ARCHITECTURE §5.4a): the statuses that are degraded or down, the
 * alerts that are firing, and what modules add with their `attention` hook, each once, worst
 * first, with a link to where it's looked into. Nothing is stored; what a device in
 * maintenance has is left out, as it is from notifications.
 */

export const ATTENTION_LIMITS = {
  /** For a module's hook; widgets wait 15 s for everything. */
  hookTimeoutMs: 8_000,
  itemsPerModule: 50,
  items: 100,
  /** Boards that ask within this time share one answer. */
  shareMs: 20_000,
};

const SEVERITY = { critical: 0, warning: 1 } as const;
/** Same-origin paths and http(s) only. */
const HREF = /^(\/(?![/\\])|https?:\/\/)/i;

/** A hook's answer, with anything malformed dropped. */
export function attentionItems(raw: unknown): AttentionItem[] {
  if (!Array.isArray(raw)) throw new Error('attention must return a list.');
  const str = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  return raw.flatMap((r: unknown) => {
    if (!r || typeof r !== 'object') return [];
    const x = r as Record<string, unknown>;
    const key = str(x.key, 200);
    const title = str(x.title, 200);
    if (!key || !title) return [];
    const detail = str(x.detail, 500);
    const href = str(x.href, 1000);
    const subject = str(x.subject, 220);
    const metric = str(x.metric, 100);
    const since = typeof x.since === 'string' ? Date.parse(x.since) : NaN;
    return [
      {
        key,
        title,
        severity: x.severity === 'critical' ? ('critical' as const) : ('warning' as const),
        ...(detail ? { detail } : {}),
        ...(Number.isNaN(since) ? {} : { since: new Date(since).toISOString() }),
        ...(href && HREF.test(href) ? { href } : {}),
        ...(subject ? { subject } : {}),
        ...(metric ? { metric } : {}),
      },
    ];
  });
}

type Found = AttentionEntry & { subject?: string };

export class AttentionService {
  private shared: { at: number; answer: Promise<AttentionList> } | null = null;

  constructor(
    private readonly d: {
      status: StatusService;
      alerts: AlertService;
      notify: NotifyService;
      modules: ModuleManager;
      integrations: IntegrationService;
      agents: AgentService;
      log: { warn(o: object, m?: string): void };
    },
    bus: EventBus,
    private readonly now: () => number = Date.now,
  ) {
    const forget = () => void (this.shared = null);
    for (const type of ['status.changed', 'alert.fired', 'alert.resolved'])
      bus.subscribe(type, forget);
  }

  list(): Promise<AttentionList> {
    if (this.shared && this.now() - this.shared.at < ATTENTION_LIMITS.shareMs)
      return this.shared.answer;
    const entry = { at: this.now(), answer: this.collect() };
    this.shared = entry;
    entry.answer.catch(() => {
      if (this.shared === entry) this.shared = null;
    });
    return entry.answer;
  }

  private async collect(): Promise<AttentionList> {
    const [{ items: told, unchecked }, problems, watching] = await Promise.all([
      this.fromModules(),
      this.d.status.problems(),
      this.d.status.known(),
    ]);
    // A module's own words replace the status it reported for the same thing.
    const said = new Set(told.map((i) => `${i.moduleId} ${i.subject}`));
    const statuses = (
      await Promise.all(
        problems
          .filter(
            (p) =>
              !p.reports
                .filter((r) => r.state === p.state)
                .every((r) => said.has(`${r.source.replace(/^module:/, '')} ${p.subject}`)),
          )
          .map((p) => this.fromStatus(p)),
      )
    ).filter((x) => x !== null);
    const alerts = await this.fromAlerts(told, statuses);

    const found: Found[] = [
      ...told.map(({ moduleId, ...i }) => ({ ...i, key: `${moduleId}:${i.key}` })),
      ...statuses,
      ...alerts,
    ];
    const items = (await this.outsideMaintenance(found)).sort(
      (a, b) =>
        SEVERITY[a.severity] - SEVERITY[b.severity] ||
        (b.since ?? '').localeCompare(a.since ?? '') ||
        a.title.localeCompare(b.title),
    );
    return {
      items: items.slice(0, ATTENTION_LIMITS.items),
      more: Math.max(0, items.length - ATTENTION_LIMITS.items),
      unchecked,
      watching,
    };
  }

  /** Every running module that has the hook, in parallel; one that fails is named. */
  private async fromModules() {
    const items: (AttentionEntry & { moduleId: string })[] = [];
    const unchecked: string[] = [];
    await Promise.all(
      this.d.modules.list().map(async (m) => {
        // One that crashed has a status of its own.
        if (m.state !== 'enabled' || m.run.state !== 'running' || !m.run.capabilities?.attention)
          return;
        const name = m.manifest.name;
        try {
          const types = (m.manifest.integrationTypes ?? []).map((t) => `${m.id}.${t.id}`);
          const integrations = await this.d.integrations.allForWidget(types, m.id);
          const worker = this.d.modules.supervisor.worker(m.id);
          if (!worker) throw new Error('not running');
          const got = attentionItems(
            await worker.call('attention', { integrations }, ATTENTION_LIMITS.hookTimeoutMs),
          );
          const seen = new Set<string>();
          for (const i of got.slice(0, ATTENTION_LIMITS.itemsPerModule)) {
            if (seen.has(i.key)) continue;
            seen.add(i.key);
            items.push({ ...i, source: name, moduleId: m.id });
          }
        } catch (err) {
          this.d.log.warn({ err, module: m.id }, 'module could not say what needs attention');
          unchecked.push(name);
        }
      }),
    );
    return { items, unchecked: unchecked.sort() };
  }

  /** A status in words. Null: it's about something that is gone or switched off. */
  private async fromStatus(p: RolledUp): Promise<Found | null> {
    const down = p.state === 'down';
    const base = {
      key: `status:${p.subject}`,
      subject: p.subject,
      severity: down ? ('critical' as const) : ('warning' as const),
      ...(p.changedAt ? { since: p.changedAt.toISOString() } : {}),
    };
    const detail = p.reason ? { detail: p.reason } : {};
    const at = p.subject.indexOf(':');
    const kind = at < 0 ? p.subject : p.subject.slice(0, at);
    const id = p.subject.slice(at + 1);

    if (p.subject === 'backup')
      return {
        ...base,
        ...(down ? detail : {}),
        title: down ? "Colony's last backup failed" : "Colony's backup is overdue",
        source: 'Backups',
        href: '/admin/backups',
      };
    if (kind === 'agent') {
      const a = await this.d.agents.get(id).catch(() => null);
      if (!a || a.revokedAt) return null;
      return {
        ...base,
        ...(down ? {} : detail),
        title: down ? `${a.name} is offline` : `The agent on ${a.name} has a problem`,
        source: 'Agents',
        href: a.deviceId === null ? '/admin/agents' : `/devices/${a.deviceId}`,
      };
    }
    if (kind === 'integration') {
      const i = await this.d.integrations.get(Number(id)).catch(() => null);
      // Nobody checks it any more while its module is off, so what it says is old.
      if (!i || this.d.modules.get(i.moduleId)?.state !== 'enabled') return null;
      return {
        ...base,
        ...detail,
        title: down ? `${i.name} can't be reached` : `${i.name} has a problem`,
        source: 'Integrations',
        href: '/admin/integrations',
      };
    }
    const by = p.reports.find((r) => r.state === p.state)?.source ?? 'core';
    if (kind === 'module' && by === 'core') {
      const m = this.d.modules.get(id);
      if (!m || m.state !== 'enabled') return null;
      return {
        ...base,
        ...detail,
        title: `The ${m.manifest.name} module ${down ? 'has stopped working' : 'is restarting after a crash'}`,
        source: 'Modules',
        href: `/admin/modules/${id}`,
      };
    }
    const m = by.startsWith('module:') ? this.d.modules.get(by.slice(7)) : null;
    if (!m || m.state !== 'enabled') return null;
    const page = m.manifest.pages?.find((x) => x.nav !== false) ?? m.manifest.pages?.[0];
    return {
      ...base,
      title: (p.reason ?? `${m.manifest.name} reports a problem`).slice(0, 200),
      source: m.manifest.name,
      ...(page
        ? { href: page.admin ? `/admin/m/${m.id}/${page.id}` : `/m/${m.id}/${page.id}` }
        : {}),
    };
  }

  /** Firing alerts that say something the rest of the list doesn't. */
  private async fromAlerts(told: AttentionItem[], statuses: Found[]): Promise<Found[]> {
    const firing = (await this.d.alerts.current()).filter(
      // An "info" rule asks to be told, not to act.
      (a) => a.state === 'firing' && a.severity !== 'info',
    );
    if (!firing.length) return [];
    const rules = new Map((await this.d.alerts.list()).map((r) => [r.id, r]));
    const metrics = new Set(told.filter((i) => i.metric).map((i) => `${i.subject} ${i.metric}`));
    const listed = new Set([...told, ...statuses].flatMap((i) => i.subject ?? []));
    const out: Found[] = [];
    for (const a of firing) {
      const rule = rules.get(a.ruleId);
      if (!rule) continue;
      if (rule.kind === 'metric' && metrics.has(`${a.subject} ${rule.condition.key}`)) continue;
      if (rule.kind === 'status') {
        // A device is down because of something on it (its agent, say), and that is listed.
        const s = await this.d.status.get(a.subject);
        if (s.reports.some((r) => r.state === s.state && listed.has(r.subject))) continue;
      }
      const device = /^device:(\d+)$/.exec(a.subject);
      const detail =
        a.reason ??
        (rule.kind === 'metric' && a.value !== null
          ? `${rule.condition.key} is ${Math.round(a.value * 10) / 10} (${rule.condition.op} ${rule.condition.threshold}).`
          : undefined);
      out.push({
        key: `alert:${a.ruleId}:${a.subject}`,
        subject: a.subject,
        title: `${a.subjectName}: ${a.rule}`,
        ...(detail ? { detail } : {}),
        severity: a.severity === 'critical' ? 'critical' : 'warning',
        since: a.since,
        source: 'Alert rules',
        href: device ? `/devices/${device[1]}` : '/admin/alerts',
      });
    }
    return out;
  }

  private async outsideMaintenance(items: Found[]): Promise<Found[]> {
    if (!items.length || !(await this.d.notify.listWindows()).some((w) => w.active)) return items;
    const covered = await Promise.all(
      items.map((i) => this.d.notify.maintenanceFor(i.subject ?? null)),
    );
    return items.filter((_, n) => !covered[n]);
  }
}
