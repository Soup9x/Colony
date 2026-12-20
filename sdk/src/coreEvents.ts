/**
 * Event types only the core publishes. A module can't publish one, whatever its manifest
 * declares: rules and other modules that listen for `device.deleted` or `alert.fired` must be
 * able to take them as the core's word. The core (hub/events.ts) and the fake core
 * (testing.ts) both refuse them; a core test keeps this list equal to the core's own.
 */
export const CORE_EVENT_NAMES: readonly string[] = [
  'status.changed',
  'module.installed',
  'module.uninstalled',
  'module.upgraded',
  'module.enabled',
  'module.disabled',
  'job.completed',
  'job.failed',
  'action.ran',
  'device.created',
  'device.updated',
  'device.deleted',
  'board.created',
  'board.updated',
  'board.deleted',
  'integration.created',
  'integration.updated',
  'integration.deleted',
  'integration.down',
  'backup.failed',
  'appearance.updated',
  'check.updated',
  'agent.enrolled',
  'agent.connected',
  'agent.disconnected',
  'agent.updated',
  'agent.revoked',
  'agent.deleted',
  'agent.sample',
  'alert.fired',
  'alert.resolved',
  'webhook.received',
];

export const isCoreEvent = (type: string): boolean => CORE_EVENT_NAMES.includes(type);
