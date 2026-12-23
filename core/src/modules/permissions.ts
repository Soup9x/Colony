import type { ManifestPermissions } from '@colony/sdk';

/**
 * What a module may do, in words an admin can approve, and what an upgrade adds compared
 * to what was approved before (anything new needs approval again).
 */

export interface PermissionItem {
  /** Stable key, e.g. `network:api.example.com`, `secrets`. */
  key: string;
  /** Plain-language description for the approval screen. */
  label: string;
  /** Worth a second look (loopback hosts, wide wildcards, write access). */
  caution?: string;
}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])(:\d+)?$/i;

export function describePermissions(p: ManifestPermissions | undefined): PermissionItem[] {
  const out: PermissionItem[] = [];
  for (const host of p?.network ?? []) {
    if (host === 'integration') {
      out.push({
        key: 'network:integration',
        label: 'Connect to the services you link it to (integrations)',
      });
      continue;
    }
    if (host === 'widgets') {
      out.push({
        key: 'network:widgets',
        label: 'Connect to the addresses you enter in its widgets (feeds, calendars)',
      });
      continue;
    }
    const item: PermissionItem = { key: `network:${host}`, label: `Connect to ${host}` };
    if (LOOPBACK.test(host))
      item.caution =
        'This is the Colony host itself; the module could reach services listening only locally.';
    else if (host.startsWith('*.') && host.split('.').length <= 2)
      item.caution = `Any address ending in ${host.slice(1)}.`;
    out.push(item);
  }
  if (p?.secrets) out.push({ key: 'secrets', label: 'Store passwords and API keys (encrypted)' });
  if (p?.actions)
    out.push({ key: 'actions', label: 'Offer actions you can run (with confirmation)' });
  if (p?.checks)
    out.push({
      key: 'checks',
      label: 'Have Colony check whether addresses answer (web, ping, port or DNS), and how fast',
    });
  if (p?.attention)
    out.push({
      key: 'attention',
      label: 'See everything Colony finds wrong (devices, services, integrations, backups)',
    });
  if (p?.inbox)
    out.push({
      key: 'inbox',
      label: 'Receive messages from other machines, at addresses of its own with a token each',
      caution:
        'Whoever has such a token can send to the module, also over the internet if Colony is reachable there.',
    });
  if (p?.devices === 'read') out.push({ key: 'devices:read', label: 'Read your device inventory' });
  if (p?.devices === 'write') {
    out.push({
      key: 'devices:write',
      label: 'Read and change your device inventory',
      caution: 'Can add, edit and remove devices.',
    });
  }
  for (const c of p?.agentCollectors ?? []) {
    out.push({ key: `collector:${c}`, label: `Read "${c}" data from your agents` });
  }
  return out;
}

/** Permissions in `requested` that `approved` doesn't already cover. */
export function addedPermissions(
  approved: ManifestPermissions | null | undefined,
  requested: ManifestPermissions | undefined,
): PermissionItem[] {
  const have = new Set(describePermissions(approved ?? {}).map((i) => i.key));
  // devices:write covers devices:read
  if (have.has('devices:write')) have.add('devices:read');
  return describePermissions(requested).filter((i) => !have.has(i.key));
}
