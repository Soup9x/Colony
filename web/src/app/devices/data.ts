import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';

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
  compatible: boolean;
  online: boolean;
  collectors: { name: string; version: number }[];
  uptimeSec: number | null;
  deviceId: number | null;
  createdAt: string;
  connectedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  update: { version: string; state: string; error?: string; at: string } | null;
  updateAvailable: string | null;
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

export interface AgentCommands {
  server: string;
  /** False when Colony is reached over a real certificate (reverse proxy). */
  pinned: boolean;
  /** The Docker command mounts the Docker socket (a module needs the docker collector). */
  dockerSocket: boolean;
  linux: string;
  windows: string;
  docker: string;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The install one-liners for a token (SPEC: install one-liners per OS). On plain HTTP the
 * agent uses TLS to the same host and port, pinned to Colony's certificate; behind an HTTPS
 * reverse proxy it uses the page's own origin and normal certificate checks.
 */
export function agentCommands(
  origin: string,
  conn: Pick<AgentConnection, 'fingerprint' | 'spkiPin' | 'dockerImage' | 'collectors'>,
  token: string,
  allowActions: boolean,
): AgentCommands {
  const url = new URL(origin);
  const pinned = url.protocol === 'http:' && Boolean(conn.fingerprint && conn.spkiPin);
  const server = pinned ? `https://${url.host}` : url.origin;
  const fp = pinned ? conn.fingerprint! : '';
  const dockerSocket = conn.collectors.includes('docker');

  const shArgs = [
    `--server ${q(server)}`,
    `--token ${q(token)}`,
    ...(pinned ? [`--fingerprint ${fp}`] : []),
    ...(allowActions ? ['--allow-actions'] : []),
  ].join(' ');
  const curl = pinned
    ? `curl -fsSLk --pinnedpubkey ${q(`sha256//${conn.spkiPin}`)} ${q(`${server}/agent/install.sh`)}`
    : `curl -fsSL ${q(`${server}/agent/install.sh`)}`;
  const linux = `${curl} | sudo sh -s -- ${shArgs}`;

  const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const windows = [
    '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    ...(pinned
      ? [
          `[Net.ServicePointManager]::ServerCertificateValidationCallback = { param($s, $c) $c.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -eq ${ps(fp)} }`,
        ]
      : []),
    `iex (New-Object Net.WebClient).DownloadString(${ps(`${server}/agent/install.ps1`)})`,
    `Install-ColonyAgent -Server ${ps(server)} -Token ${ps(token)}${pinned ? ` -Fingerprint ${ps(fp)}` : ''}${allowActions ? ' -AllowActions' : ''}`,
  ].join('; ');

  const docker = [
    'docker run -d --name colony-agent --restart unless-stopped',
    `-e COLONY_SERVER=${q(server)}`,
    `-e COLONY_TOKEN=${q(token)}`,
    ...(pinned ? [`-e COLONY_FINGERPRINT=${fp}`] : []),
    ...(allowActions ? ['-e COLONY_ALLOW_ACTIONS=1'] : []),
    '-e COLONY_AGENT_HOSTNAME="$(hostname)"',
    '-v colony-agent:/var/lib/colony-agent',
    // The docker collector reads (and, with actions allowed, starts/stops) containers
    // through the Engine API on the host's socket.
    ...(dockerSocket ? ['-v /var/run/docker.sock:/var/run/docker.sock'] : []),
    '-v /etc/os-release:/host/etc/os-release:ro',
    conn.dockerImage,
  ].join(' \\\n  ');

  return { server, pinned, dockerSocket, linux, windows, docker };
}
