import type { AgentBuilds } from './builds.js';

/**
 * Install scripts served at /agent/install.sh and /agent/install.ps1 (ARCHITECTURE §8.4).
 * They embed the SHA-256 of every bundled binary. The one-liner shown in the UI fetches the
 * script over TLS pinned to Colony's certificate, so the script is authentic; the binary
 * download then only needs its checksum, which works with any downloader.
 */

function table(builds: AgentBuilds | null): string {
  return (builds?.files ?? []).map((f) => `${f.os} ${f.arch} ${f.sha256}`).join('\n');
}

export function installSh(builds: AgentBuilds | null): string {
  return `#!/bin/sh
# Colony agent installer for Linux and FreeBSD, served by your Colony.
# Usage (copy the full command from Colony → Admin → Agents):
#   curl -fsSL <colony>/agent/install.sh | sudo sh -s -- --server URL --token TOKEN [--fingerprint SHA256] [--allow-actions]
set -eu

VERSION='${builds?.version ?? ''}'
BUILDS='${table(builds)}'

SERVER='' TOKEN='' FINGERPRINT='' ALLOW=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER=$2; shift 2 ;;
    --token) TOKEN=$2; shift 2 ;;
    --fingerprint) FINGERPRINT=$2; shift 2 ;;
    --allow-actions) ALLOW=--allow-actions; shift ;;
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

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
URL="$SERVER/agent/download/$OS/$ARCH"
echo "Downloading the Colony agent $VERSION for $OS/$ARCH..."
# The checksum below is what makes this download trustworthy, so certificate checks are off
# here (Colony's own certificate is self-signed).
if command -v curl >/dev/null 2>&1; then
  curl -fsSLk -o "$TMP" "$URL"
elif command -v wget >/dev/null 2>&1; then
  wget -q --no-check-certificate -O "$TMP" "$URL"
elif command -v fetch >/dev/null 2>&1; then
  fetch -q --no-verify-peer -o "$TMP" "$URL"
else
  fail "need curl, wget or fetch."
fi

if command -v sha256sum >/dev/null 2>&1; then GOT=$(sha256sum "$TMP" | cut -d' ' -f1)
elif command -v sha256 >/dev/null 2>&1; then GOT=$(sha256 -q "$TMP")
else GOT=$(shasum -a 256 "$TMP" | cut -d' ' -f1)
fi
[ "$GOT" = "$SUM" ] || fail "checksum mismatch: the download isn't the agent Colony offered."

install -m 0755 "$TMP" /usr/local/bin/colony-agent
if [ -n "$FINGERPRINT" ]; then
  /usr/local/bin/colony-agent install --server "$SERVER" --token "$TOKEN" --fingerprint "$FINGERPRINT" $ALLOW
else
  /usr/local/bin/colony-agent install --server "$SERVER" --token "$TOKEN" $ALLOW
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
    [switch] $AllowActions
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
  # The checksum below is what makes the download trustworthy.
  [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
  try {
    (New-Object Net.WebClient).DownloadFile("$Server/agent/download/windows/amd64", $tmp)
  } finally {
    [Net.ServicePointManager]::ServerCertificateValidationCallback = $null
  }
  $got = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
  if ($got -ne $sha256) { Remove-Item $tmp; throw 'Checksum mismatch: the download is not the agent Colony offered.' }
  if (Test-Path $exe) { & $exe uninstall 2>$null | Out-Null }
  Move-Item -Force $tmp $exe

  $a = @('install', '--server', $Server, '--token', $Token)
  if ($Fingerprint) { $a += @('--fingerprint', $Fingerprint) }
  if ($AllowActions) { $a += '--allow-actions' }
  & $exe @a
  if ($LASTEXITCODE -ne 0) { throw "colony-agent install failed ($LASTEXITCODE)." }
}
`;
}
