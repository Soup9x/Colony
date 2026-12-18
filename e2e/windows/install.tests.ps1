# Windows agent install, end to end, on Windows PowerShell 5.1 (CI job `windows-agent`).
# Runs the exact one-liner the UI generates against e2e/windows/fake-colony.ts, which serves
# Colony's real install.ps1 over its self-signed certificate on a plain-HTTP port.
#
#   powershell -NoProfile -File e2e/windows/install.tests.ps1 -Base http://127.0.0.1:18192
param([Parameter(Mandatory)] [string] $Base)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $env:ProgramFiles 'Colony Agent\colony-agent.exe'
$failures = 0

function Pass($m) { Write-Host "  ok    $m" -ForegroundColor Green }
function Fail($m) { Write-Host "  FAIL  $m" -ForegroundColor Red; $script:failures++ }
function Check($cond, $m) { if ($cond) { Pass $m } else { Fail $m } }

function New-Token { (Invoke-RestMethod -Method Post "$Base/_test/token").token }
function Get-State { Invoke-RestMethod "$Base/_test/state" }
function Get-Command([string] $token) { Invoke-RestMethod "$Base/_test/command?token=$token" }

# Run a one-liner the way a user pastes it: a fresh Windows PowerShell 5.1 process.
function Invoke-OneLiner([string] $cmd) {
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $enc 2>&1 | ForEach-Object { "      $_" } | Write-Host }
  finally { $ErrorActionPreference = $prev }
  return $LASTEXITCODE
}

function Test-Running {
  $s = Get-Service colony-agent -ErrorAction SilentlyContinue
  return $s -and $s.Status -eq 'Running'
}

# No systemd-style (or any) dependencies on the Windows service.
function Get-Dependencies {
  $out = & sc.exe qc colony-agent
  $line = $out | Where-Object { $_ -match 'DEPENDENCIES' }
  return (($line -replace '.*DEPENDENCIES\s*:\s*', '').Trim())
}

function Wait-Connected([string] $what) {
  for ($i = 0; $i -lt 30; $i++) {
    if ((Get-State).connected.Count -ge 1) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

Write-Host "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition))"
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'This test must run on Windows PowerShell 5.1.' }

Write-Host '1. Clean install with the generated command'
$token1 = New-Token
$cmd1 = Get-Command $token1
Check ($cmd1 -match [regex]::Escape((Get-State).fingerprint)) 'the command carries the certificate fingerprint'
Check ($cmd1 -match "Install-ColonyAgent -Server 'https://127\.0\.0\.1:\d+'") 'the command uses TLS on the same port'
$code = Invoke-OneLiner $cmd1
Check ($code -eq 0) "install exits 0 (got $code)"
Check (Test-Running) 'the service is Running'
$deps = Get-Dependencies
Check (-not $deps) "the service has no dependencies (got '$deps')"
Check ((Get-State).enrolled.Count -eq 1) 'enrolled once'
Check (Wait-Connected) 'the agent connected over the pinned certificate'

Write-Host '2a. Rerun the same command after a failed install (service exists, cannot start)'
Stop-Service colony-agent
& sc.exe config colony-agent depend= NoSuchDependency | Out-Null
$code = Invoke-OneLiner $cmd1
Check ($code -eq 0) "rerun exits 0 (got $code)"
Check (Test-Running) 'the service is Running again'
Check (-not (Get-Dependencies)) 'the broken service was replaced'
Check ((Get-State).enrolled.Count -eq 1) 'the used code was not needed: saved enrollment kept'

Write-Host '2b. Rerun after a failed install (exe present, service gone)'
$prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
& $exe uninstall 2>&1 | Out-Null
$ErrorActionPreference = $prev
Check (-not (Get-Service colony-agent -ErrorAction SilentlyContinue)) 'service removed for the test'
$code = Invoke-OneLiner $cmd1
Check ($code -eq 0) "rerun exits 0 (got $code)"
Check (Test-Running) 'the service is Running again'

Write-Host '3. Reinstall with a new code'
$code = Invoke-OneLiner (Get-Command (New-Token))
Check ($code -eq 0) "reinstall exits 0 (got $code)"
Check (Test-Running) 'the service is Running'
Check ((Get-State).enrolled.Count -eq 2) 'enrolled again with the new code'

Write-Host '4. A wrong fingerprint is refused'
$wrong = (Get-Command (New-Token)) -replace (Get-State).fingerprint, ('0' * 64)
$code = Invoke-OneLiner $wrong
Check ($code -ne 0) "install with a wrong fingerprint fails (got $code)"
Check ((Get-State).enrolled.Count -eq 2) 'nothing enrolled'
Check (Test-Running) 'the installed agent is untouched'

Write-Host 'Cleanup'
$prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
& $exe uninstall --purge 2>&1 | Out-Null
$ErrorActionPreference = $prev

if ($failures) { Write-Host "$failures check(s) failed" -ForegroundColor Red; exit 1 }
Write-Host 'All Windows install checks passed' -ForegroundColor Green
