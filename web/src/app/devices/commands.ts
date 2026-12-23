/**
 * The agent install one-liners (SPEC: one copy-paste line per OS), generated in the browser
 * for a one-time token. Pure (no React, no API calls) so CI can run the exact Windows command
 * on a real Windows PowerShell 5.1 (e2e/windows).
 *
 * Trust: every command carries the fingerprint of Colony's self-signed agent certificate.
 * The agent, the PowerShell installer and the Linux installer accept exactly that
 * certificate, or one the system trusts for the server's name (a reverse proxy with a real
 * certificate). Nothing skips verification.
 */

export interface CommandConnection {
  /** SHA-256 of Colony's agent certificate (hex). Null only when Colony serves no TLS. */
  fingerprint: string | null;
  /** base64 SHA-256 of its public key, for curl --pinnedpubkey. */
  spkiPin: string | null;
  dockerImage: string;
  /** Collectors enabled modules need; `docker` adds the Docker socket mount. */
  collectors: string[];
}

export interface AgentCommands {
  /** The address the agent connects to (always https: Colony answers TLS on its web port). */
  server: string;
  /** The commands carry Colony's certificate fingerprint. */
  pinned: boolean;
  /** The Docker command mounts the Docker socket (a module needs the docker collector). */
  dockerSocket: boolean;
  linux: string;
  windows: string;
  docker: string;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * An address as typed: "colony.lan:8080" means http. Null while it isn't an address yet (the
 * field is typed into, so half an address is normal and must not break the page).
 */
export function parseAddress(address: string): URL | null {
  const a = address.trim();
  const bare = /^(\[[0-9a-f:.]+\]|[^\s/:[\]]+)(:\d+)?(\/\S*)?$/i;
  try {
    if (!a.includes('://') && !bare.test(a)) return null;
    const url = new URL(a.includes('://') ? a : `http://${a}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url : null;
  } catch {
    return null;
  }
}

/**
 * The server an agent uses for an address Colony is reached at. Plain HTTP means Colony
 * itself on that port, which also answers TLS (with its own certificate) on the same port.
 * HTTPS is used as is (a reverse proxy, or Colony's port given as https).
 */
export function agentServer(address: string): string {
  const url = parseAddress(address);
  if (!url) throw new TypeError(`Not an address: ${address}`);
  if (url.protocol === 'https:') return url.origin;
  // hostname keeps IPv6 brackets; an empty port means http's default, 80.
  return `https://${url.hostname}:${url.port || '80'}`;
}

export function agentCommands(
  address: string,
  conn: CommandConnection,
  token: string,
  allowActions: boolean,
  /** Off: the agent never updates itself (Docker agents never do: they follow the image). */
  selfUpdate = true,
): AgentCommands | null {
  const url = parseAddress(address);
  if (!url) return null;
  const direct = url.protocol === 'http:';
  const server = agentServer(address);
  const fp = conn.fingerprint ?? '';
  const pinned = Boolean(fp);
  const dockerSocket = conn.collectors.includes('docker');

  const shArgs = [
    `--server ${q(server)}`,
    `--token ${q(token)}`,
    ...(pinned ? [`--fingerprint ${fp}`] : []),
    ...(allowActions ? ['--allow-actions'] : []),
    ...(selfUpdate ? [] : ['--no-self-update']),
  ].join(' ');
  // Colony's own port: curl accepts exactly its key (-k turns off only the CA check; the pin
  // is still enforced). Through a proxy: normal certificate checks.
  const curl =
    direct && conn.spkiPin
      ? `curl -fsSLk --pinnedpubkey ${q(`sha256//${conn.spkiPin}`)} ${q(`${server}/agent/install.sh`)}`
      : `curl -fsSL ${q(`${server}/agent/install.sh`)}`;
  const linux = `${curl} | sudo sh -s -- ${shArgs}`;

  const windows = [
    '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    // Windows' own verification, or Colony's certificate by its fingerprint.
    ...(pinned
      ? [
          `[Net.ServicePointManager]::ServerCertificateValidationCallback = { param($s, $c, $ch, $e) ($e -eq 'None') -or ($c.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -eq ${ps(fp)}) }`,
        ]
      : []),
    // Say what is wrong when this machine can't reach Colony (a VPN, DNS), and never run an
    // answer that isn't the installer (a sign-in page in front of Colony).
    `$w = New-Object Net.WebClient`,
    `$w.Headers.Add('User-Agent', 'colony-agent-install')`,
    `$i = try { $w.DownloadString(${ps(`${server}/agent/install.ps1`)}) } catch { $_.Exception.GetBaseException().Message }`,
    `if ($i -notlike '# Colony agent installer*') { if ($i -like '*<html*') { $i = 'a web page answered instead of Colony (a sign-in page?)' }; throw ${ps(`Couldn't get the installer from ${server}. A VPN, firewall or DNS on this PC may block that address; if so, pick another one under "Address agents connect to" in Colony. Details: `)} + $i }`,
    'iex $i',
    `Install-ColonyAgent -Server ${ps(server)} -Token ${ps(token)}${pinned ? ` -Fingerprint ${ps(fp)}` : ''}${allowActions ? ' -AllowActions' : ''}${selfUpdate ? '' : ' -NoSelfUpdate'}`,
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
