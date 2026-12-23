import type { AgentBuilds } from './builds.js';

/**
 * Install scripts served at /agent/install.sh and /agent/install.ps1 (ARCHITECTURE §8.4).
 * The one-liner shown in the UI fetches the script over TLS pinned to Colony's certificate.
 * The script downloads the binary the same way, accepting only Colony's own certificate (the
 * pin) or one the system trusts for that name (a reverse proxy), then checks the SHA-256
 * embedded here. Nothing turns certificate verification off.
 */

/** What the scripts pin: Colony's self-signed agent certificate. */
export interface InstallPin {
  /** base64 SHA-256 of the certificate's public key (curl --pinnedpubkey). */
  spkiPin: string;
}

function table(builds: AgentBuilds | null): string {
  return (builds?.files ?? []).map((f) => `${f.os} ${f.arch} ${f.sha256}`).join('\n');
}

export function installSh(builds: AgentBuilds | null, pin: InstallPin | null): string {
  return `#!/bin/sh
# Colony agent installer for Linux and FreeBSD, served by your Colony.
# Usage (copy the full command from Colony → Admin → Agents):
#   curl -fsSL <colony>/agent/install.sh | sudo sh -s -- --server URL --token TOKEN [--fingerprint SHA256] [--allow-actions] [--no-self-update]
set -eu

VERSION='${builds?.version ?? ''}'
BUILDS='${table(builds)}'
SPKI_PIN='${pin?.spkiPin ?? ''}'

SERVER='' TOKEN='' FINGERPRINT='' ALLOW='' NOUPDATE=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER=$2; shift 2 ;;
    --token) TOKEN=$2; shift 2 ;;
    --fingerprint) FINGERPRINT=$2; shift 2 ;;
    --allow-actions) ALLOW=--allow-actions; shift ;;
    --no-self-update) NOUPDATE=--no-self-update; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "colony-agent install: $*" >&2; exit 1; }
[ -n "$VERSION" ] || fail "this Colony has no bundled agent builds (development build?)."
[ -n "$SERVER" ] && [ -n "$TOKEN" ] || fail "--server and --token are required."
[ "$(id -u)" = 0 ] || fail "run as root (sudo)."

case "$(uname -s)" in
  Linux) OS=linux ;;
  FreeBSD) OS=freebsd ;;
  *) fail "unsupported system $(uname -s); use the Docker agent instead." ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  armv7*|armv8l) ARCH=arm ;;
  *) fail "unsupported CPU $(uname -m)." ;;
esac
SUM=$(printf '%s\\n' "$BUILDS" | awk -v o="$OS" -v a="$ARCH" '$1 == o && $2 == a { print $3 }')
[ -n "$SUM" ] || fail "no agent build for $OS/$ARCH."

command -v curl >/dev/null 2>&1 || fail "need curl."
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
URL="$SERVER/agent/download/$OS/$ARCH"
echo "Downloading the Colony agent $VERSION for $OS/$ARCH..."
# Colony's own certificate is self-signed: accept exactly its key (-k turns off only the CA
# check; curl still enforces the pin). Behind a reverse proxy with a real certificate, the
# pin doesn't match and the normal CA-verified download is used instead.
if ! { [ -n "$SPKI_PIN" ] && curl -fsSLk --pinnedpubkey "sha256//$SPKI_PIN" -o "$TMP" "$URL" 2>/dev/null; }; then
  CODE=0
  curl -fsSL -o "$TMP" "$URL" || CODE=$?
  case $CODE in
    0) ;;
    5|6|7|28) fail "this host can't reach $SERVER. A VPN, a firewall or DNS may be in the way. Pick an address this host can reach under 'Address agents connect to' in Colony." ;;
    22) fail "$SERVER answered with an error. If it needs a sign-in (such as Cloudflare Access) or blocks bots, let /agent/ through." ;;
    35|51|60|90) fail "couldn't download from $SERVER: its certificate is neither Colony's own nor trusted by this system." ;;
    *) fail "couldn't download from $SERVER (curl exit code $CODE)." ;;
  esac
fi

if command -v sha256sum >/dev/null 2>&1; then GOT=$(sha256sum "$TMP" | cut -d' ' -f1)
elif command -v sha256 >/dev/null 2>&1; then GOT=$(sha256 -q "$TMP")
else GOT=$(shasum -a 256 "$TMP" | cut -d' ' -f1)
fi
[ "$GOT" = "$SUM" ] || fail "checksum mismatch: the download isn't the agent Colony offered."

install -m 0755 "$TMP" /usr/local/bin/colony-agent
if [ -n "$FINGERPRINT" ]; then
  /usr/local/bin/colony-agent install --server "$SERVER" --token "$TOKEN" --fingerprint "$FINGERPRINT" $ALLOW $NOUPDATE
else
  /usr/local/bin/colony-agent install --server "$SERVER" --token "$TOKEN" $ALLOW $NOUPDATE
fi
`;
}

export function installPs1(builds: AgentBuilds | null): string {
  const win = builds?.files.find((f) => f.os === 'windows' && f.arch === 'amd64');
  return `# Colony agent installer for Windows, served by your Colony. Run the full command from
# Colony -> Admin -> Agents in an elevated (Administrator) PowerShell.
$ErrorActionPreference = 'Stop'

function Install-ColonyAgent {
  param(
    [Parameter(Mandatory)] [string] $Server,
    [Parameter(Mandatory)] [string] $Token,
    [string] $Fingerprint = '',
    [switch] $AllowActions,
    [switch] $NoSelfUpdate
  )
  $version = '${builds?.version ?? ''}'
  $sha256 = '${win?.sha256 ?? ''}'
  if (-not $sha256) { throw 'This Colony has no Windows agent build.' }
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as Administrator.'
  }
  if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw "Unsupported CPU $env:PROCESSOR_ARCHITECTURE." }

  $dir = Join-Path $env:ProgramFiles 'Colony Agent'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $exe = Join-Path $dir 'colony-agent.exe'
  $tmp = "$exe.download"
  Write-Host "Downloading the Colony agent $version..."
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  # Accept only Colony's own certificate (the fingerprint) or one Windows already trusts for
  # this name (a reverse proxy). Without a fingerprint, Windows' normal checks apply.
  if ($Fingerprint) {
    $pin = $Fingerprint.ToLower()
    [Net.ServicePointManager]::ServerCertificateValidationCallback = {
      param($s, $cert, $chain, $errors)
      ($errors -eq [Net.Security.SslPolicyErrors]::None) -or
        ($cert.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256).ToLower() -eq $pin)
    }.GetNewClosure()
  }
  try {
    $web = New-Object Net.WebClient
    $web.Headers.Add('User-Agent', 'colony-agent-install')
    $web.DownloadFile("$Server/agent/download/windows/amd64", $tmp)
  } catch {
    throw "Couldn't download the agent from \${Server}: $($_.Exception.GetBaseException().Message)"
  } finally {
    [Net.ServicePointManager]::ServerCertificateValidationCallback = $null
  }
  $got = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
  if ($got -ne $sha256) { Remove-Item $tmp; throw 'Checksum mismatch: the download is not the agent Colony offered.' }

  # A previous (possibly failed) install: remove its service first. Only call uninstall when
  # the service exists; a native command's stderr is a terminating error under
  # $ErrorActionPreference = 'Stop' in Windows PowerShell 5.1.
  if (Get-Service -Name colony-agent -ErrorAction SilentlyContinue) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      if (Test-Path $exe) { & $exe uninstall 2>&1 | Out-Null }
      else { Stop-Service colony-agent -ErrorAction SilentlyContinue; sc.exe delete colony-agent | Out-Null }
    } finally { $ErrorActionPreference = $prev }
  }
  # A stopped service can hold the file for a moment.
  for ($i = 0; ; $i++) {
    try { Move-Item -Force $tmp $exe; break }
    catch { if ($i -ge 15) { throw "Couldn't replace $exe (still in use?): $_" }; Start-Sleep -Seconds 1 }
  }

  $a = @('install', '--server', $Server, '--token', $Token)
  if ($Fingerprint) { $a += @('--fingerprint', $Fingerprint) }
  if ($AllowActions) { $a += '--allow-actions' }
  if ($NoSelfUpdate) { $a += '--no-self-update' }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $exe @a 2>&1 | ForEach-Object { "$_" } | Write-Host } finally { $ErrorActionPreference = $prev }
  if ($LASTEXITCODE -ne 0) { throw "colony-agent install failed (exit code $LASTEXITCODE). See the messages above." }

  # The service must actually run, not just exist.
  $svc = Get-Service -Name colony-agent -ErrorAction SilentlyContinue
  if (-not $svc) { throw 'The colony-agent service was not created.' }
  $running = $false
  try {
    $svc.WaitForStatus([ServiceProcess.ServiceControllerStatus]::Running, [TimeSpan]::FromSeconds(30))
    Start-Sleep -Seconds 3 # still running, not crashing straight away
    $svc.Refresh()
    $running = $svc.Status -eq [ServiceProcess.ServiceControllerStatus]::Running
  } catch { }
  if (-not $running) {
    $log = Join-Path $env:ProgramData 'Colony Agent\\agent.log'
    throw "The colony-agent service is installed but not running ($($svc.Status)). Check $log and 'sc.exe qc colony-agent'."
  }
  Write-Host 'The Colony agent service is running.'
}
`;
}
