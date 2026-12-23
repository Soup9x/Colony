import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import type { DeviceLayout } from './layout.js';

/** Devices and agents as the API returns them (core/src/hub/devices.ts, agents/service.ts). */

export interface Device {
  id: number;
  name: string;
  address: string | null;
  icon: string | null;
  tags: string[];
  parentId: number | null;
  agentId: string | null;
  typeId: string | null;
  fields: Record<string, unknown>;
  notes: string | null;
  /** How its page is arranged; null: the default. */
  layout: DeviceLayout | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceType {
  id: string;
  name: string;
  icon: string | null;
  source: string;
}

export type StatusState = 'up' | 'degraded' | 'down' | 'unknown';

export interface DeviceStatus {
  id: number;
  state: StatusState;
  reason: string | null;
}

/** One thing an agent reads or could read (core: AgentReading). */
export interface AgentReading {
  name: string;
  /** on: a module uses it; idle: nothing uses it; off: turn it on on the host first. */
  state: 'on' | 'idle' | 'off' | 'outdated' | 'missing';
  optIn: boolean;
  /** An older agent: it may not have the command to turn this on yet. */
  unsure?: boolean;
  /** The host refuses it. */
  locked?: boolean;
  /** An older agent; a newer one leaves this to Colony. */
  tooOld?: boolean;
  /** `idle` because this host wasn't chosen to read any (UPS). */
  unassigned?: boolean;
  modules: string[];
  lastAt: string | null;
  error: string | null;
}

/** When a host's internet speed test runs (core: AgentView.speedtest). */
export interface SpeedtestSchedule {
  /** The switch on the device's page. The host can still refuse the test altogether. */
  enabled: boolean;
  mode: 'interval' | 'times';
  everyHours: number;
  /** `HH:MM`, every day, in `timezone` (Colony's). */
  times: string[];
  timezone: string;
  nextAt: string | null;
  running: boolean;
}

export interface Agent {
  id: string;
  name: string;
  hostname: string | null;
  os: string | null;
  osName: string | null;
  arch: string | null;
  version: string | null;
  platform: string | null;
  container: boolean;
  allowActions: boolean;
  canUpdate: boolean;
  /** The host's self-update setting (`colony-agent settings`). */
  selfUpdate: boolean;
  domainController: boolean;
  compatible: boolean;
  online: boolean;
  collectors: { name: string; version: number }[];
  reads: AgentReading[];
  uptimeSec: number | null;
  deviceId: number | null;
  createdAt: string;
  connectedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  update: { version: string; state: string; error?: string; at: string } | null;
  updateAvailable: string | null;
  /** A newer build exists but isn't offered: turned off on the host, or not signed. */
  updateBlocked: 'self_update_off' | 'unsigned' | 'reinstall' | null;
  /** Null where the host doesn't allow the speed test. */
  speedtest: SpeedtestSchedule | null;
}

export interface AgentConnection {
  fingerprint: string | null;
  spkiPin: string | null;
  builds: { version: string; platforms: { os: string; arch: string }[] } | null;
  /** Always a pinned tag: the release's version, or `:local` for a local build. */
  dockerImage: string;
  /** Built by `install.sh --build`: the agent image exists only where that ran. */
  localBuild: boolean;
  /** Collectors enabled modules need (e.g. `docker`): what the Docker agent must reach. */
  collectors: string[];
  /** This host's LAN address as the installer recorded it (`COLONY_LAN_URL`), if known. */
  lanUrl: string | null;
  autoUpdate: boolean;
}

export interface DeviceSection {
  key: string;
  moduleId: string;
  id: string;
  title: string;
  element: string;
  script: string;
  icon?: string;
  deviceTypes?: string[];
  agentOnly?: boolean;
  provider?: string;
  wide?: boolean;
}

export const useDevices = () =>
  useQuery({ queryKey: ['devices'], queryFn: () => get<{ items: Device[] }>('/devices') });
export const useDeviceStatus = () =>
  useQuery({
    queryKey: ['devices', 'status'],
    queryFn: () => get<{ items: DeviceStatus[] }>('/devices/status'),
    refetchInterval: 60_000,
  });
export const useDeviceTypes = () =>
  useQuery({
    queryKey: ['device-types'],
    queryFn: () => get<{ items: DeviceType[] }>('/device-types'),
    staleTime: 60_000,
  });
export const useAgents = () =>
  useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Agent[] }>('/agents') });
export const useDeviceSections = () =>
  useQuery({
    queryKey: ['device-sections'],
    queryFn: () => get<{ items: DeviceSection[] }>('/device-sections'),
    staleTime: 60_000,
  });

/** A module's column in the Devices list (manifest.deviceColumns). */
export interface DeviceColumn {
  key: string;
  moduleId: string;
  id: string;
  title: string;
  wide?: boolean;
}

/** One cell, drawn by the core: text, with a bar when `meter` is set. */
export interface DeviceCell {
  text: string;
  meter?: { value: number; max?: number; warn?: number; crit?: number };
  stale?: boolean;
  title?: string;
}

/** Module columns and their cells (by column key, then device id), refreshed every 15 s. */
export const useDeviceColumns = () =>
  useQuery({
    queryKey: ['device-columns'],
    queryFn: () =>
      get<{
        columns: DeviceColumn[];
        cells: Record<string, Record<string, DeviceCell>>;
        failed: string[];
      }>('/device-columns'),
    refetchInterval: 15_000,
  });

export { agentCommands, agentServer, type AgentCommands } from './commands.js';
