import { randomUUID } from 'node:crypto';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import type { ColonyEvent, Json, Manifest } from '@colony/sdk';
import { isCoreEvent } from '@colony/sdk/core-events';
import { timedRegExp } from '../modules/schemaRegExp.js';

/**
 * In-process, typed event bus (ARCHITECTURE §5.5). Every type is declared: core types here,
 * module types in manifest.events (with an optional JSON Schema for the payload). Publishing
 * an undeclared type is rejected. Delivery is asynchronous and a failing subscriber never
 * affects the publisher or other subscribers. No persistence in v1.
 */

export const CORE_EVENT_TYPES: Record<string, string> = {
  'status.changed': 'A subject changed state (up, degraded, down, unknown).',
  'module.installed': 'A module was installed.',
  'module.uninstalled': 'A module was removed.',
  'module.upgraded': 'A module was upgraded or rolled back.',
  'module.enabled': 'A module was enabled.',
  'module.disabled': 'A module was disabled.',
  'job.completed': 'A background job finished.',
  'job.failed': 'A background job failed after its retries.',
  'action.ran': 'An action was run (ok or error).',
  'device.created': 'A device was added to the inventory.',
  'device.updated': 'A device was changed.',
  'device.deleted': 'A device was removed.',
  'board.created': 'A board was added.',
  'board.updated': 'A board or its content changed (payload has the new revision).',
  'board.deleted': 'A board was removed.',
  'integration.created': 'An integration was added.',
  'integration.updated': 'An integration was changed.',
  'integration.deleted': 'An integration was removed.',
  'integration.down':
    'An integration started failing its health check (payload: id, name, type, moduleId, reason).',
  'backup.failed': 'A backup failed (payload: reason).',
  'appearance.updated': 'Themes, the global appearance or global custom CSS changed.',
  'check.updated': 'An HTTP check a module asked for went up or down.',
  'agent.enrolled': 'A new agent enrolled.',
  'agent.connected': 'An agent connected.',
  'agent.disconnected': 'An agent went offline.',
  'agent.updated': 'An agent reported new details (heartbeat, update progress, rename).',
  'agent.revoked': "An agent's credential was revoked.",
  'agent.deleted': 'An agent was removed.',
  'agent.sample': 'A collector on an agent sent a reading (payload: agentId, collector, data).',
  'alert.fired':
    'An alert rule started firing for a subject (payload: ruleId, rule, severity, value).',
  'alert.resolved': 'A firing alert cleared (payload: ruleId, rule, value).',
  'webhook.received':
    'An incoming webhook was called (payload: hookId, name, contentType, body: parsed JSON or text).',
};

/** What a rule can compare in these types' payloads; modules say it in the event's schema. */
const CORE_EVENT_FIELDS: Record<string, EventField[]> = {
  'webhook.received': [{ key: 'name', title: 'Webhook' }],
};

/** Too frequent, or caused by the rules themselves: no alert rule or automation starts on these. */
export const NOISY_EVENTS = new Set([
  'agent.sample',
  'agent.updated',
  'action.ran',
  'board.updated',
]);

/** The plain values at the top of an event's payload, by its schema. */
function fieldsOf(schema: Record<string, unknown> | undefined): EventField[] {
  const plain = new Set(['string', 'number', 'integer', 'boolean']);
  const properties = (schema?.properties ?? {}) as Record<
    string,
    { type?: unknown; title?: unknown; examples?: unknown }
  >;
  return Object.entries(properties)
    .filter(([, p]) => [p.type].flat().some((t) => plain.has(t as string)))
    .map(([key, p]) => ({
      key,
      ...(typeof p.title === 'string' ? { title: p.title } : {}),
      ...(Array.isArray(p.examples) ? { examples: p.examples.slice(0, 50).map(String) } : {}),
    }));
}

export class EventError extends Error {}

export interface EventField {
  key: string;
  title?: string;
  examples?: string[];
}
export interface DeclaredEvent {
  type: string;
  source: string;
  description?: string;
  fields: EventField[];
}

type Subscriber = (e: ColonyEvent) => unknown;

export function matches(pattern: string, type: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}

export class EventBus {
  private readonly subs = new Map<number, { pattern: string; fn: Subscriber }>();
  private seq = 0;
  /** Events published since start (core metrics: event rate). */
  published = 0;
  private readonly ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    code: { regExp: timedRegExp },
  });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(
    /** Manifests of installed modules (for their declared event types). */
    private readonly manifests: () => Manifest[],
    private readonly onSubscriberError: (err: unknown, e: ColonyEvent) => void = () => {},
  ) {}

  /** All declared types: core plus every installed module's. */
  declared(): DeclaredEvent[] {
    const out: DeclaredEvent[] = Object.entries(CORE_EVENT_TYPES).map(([type, description]) => ({
      type,
      source: 'core',
      description,
      fields: CORE_EVENT_FIELDS[type] ?? [],
    }));
    for (const m of this.manifests()) {
      for (const e of m.events ?? []) {
        out.push({
          type: e.type,
          source: `module:${m.id}`,
          ...(e.description ? { description: e.description } : {}),
          fields: fieldsOf(e.schema),
        });
      }
    }
    return out;
  }

  publish(input: { type: string; source: string; subject?: string; payload?: Json }): ColonyEvent {
    const payload = input.payload ?? null;
    if (input.source === 'core') {
      if (!(input.type in CORE_EVENT_TYPES))
        throw new EventError(`Undeclared core event type "${input.type}".`);
    } else {
      if (isCoreEvent(input.type)) {
        throw new EventError(
          `Event type "${input.type}" belongs to the core; modules can't publish it.`,
        );
      }
      const id = input.source.replace(/^module:/, '');
      const m = this.manifests().find((x) => x.id === id);
      const decl = m?.events?.find((e) => e.type === input.type);
      if (!m || !decl) {
        throw new EventError(
          `Event type "${input.type}" is not declared in ${id}'s manifest.events.`,
        );
      }
      if (decl.schema) {
        const key = `${id}@${m.version}:${decl.type}`;
        let v = this.validators.get(key);
        if (!v) this.validators.set(key, (v = this.ajv.compile(decl.schema)));
        if (!v(payload)) {
          const msg = (v.errors ?? [])
            .map((e) => `${e.instancePath || 'payload'} ${e.message ?? ''}`)
            .join('; ');
          throw new EventError(`Payload of "${input.type}" doesn't match its schema: ${msg}`);
        }
      }
    }
    this.published++;
    const event: ColonyEvent = {
      id: randomUUID(),
      type: input.type,
      source: input.source,
      ...(input.subject ? { subject: input.subject } : {}),
      time: new Date().toISOString(),
      payload,
    };
    for (const { pattern, fn } of this.subs.values()) {
      if (!matches(pattern, event.type)) continue;
      queueMicrotask(() => {
        try {
          void Promise.resolve(fn(event)).catch((err: unknown) =>
            this.onSubscriberError(err, event),
          );
        } catch (err) {
          this.onSubscriberError(err, event);
        }
      });
    }
    return event;
  }

  /** Subscribe to `type`, `prefix.*` or `*`. Returns an unsubscribe function. */
  subscribe(pattern: string, fn: Subscriber): () => void {
    const id = ++this.seq;
    this.subs.set(id, { pattern, fn });
    return () => void this.subs.delete(id);
  }

  get subscriberCount(): number {
    return this.subs.size;
  }
}
