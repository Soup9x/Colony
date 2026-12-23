import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { AgentBuilds } from './builds.js';
import { installPs1, installSh } from './install.js';

const builds: AgentBuilds = {
  version: '1.2.3',
  dir: '/app/agent',
  files: [
    {
      os: 'linux',
      arch: 'amd64',
      file: 'colony-agent-linux-amd64',
      sha256: 'a'.repeat(64),
      size: 1,
    },
    {
      os: 'windows',
      arch: 'amd64',
      file: 'colony-agent-windows-amd64.exe',
      sha256: 'b'.repeat(64),
      size: 1,
    },
  ],
};

const pin = { spkiPin: 'ZEl7bl6qADVHfrksfFATBwXac7n00z0GGnzqbyunrLI=' };

describe('install scripts', () => {
  it('embed the version and every checksum, and parse as sh', () => {
    const sh = installSh(builds, pin);
    expect(sh).toContain("VERSION='1.2.3'");
    expect(sh).toContain(`linux amd64 ${'a'.repeat(64)}`);
    expect(() => execFileSync('sh', ['-n'], { input: sh })).not.toThrow();
  });

  it('pass the host settings chosen in the install dialog on to the agent', () => {
    const sh = installSh(builds, pin);
    expect(sh).toContain('--no-self-update) NOUPDATE=--no-self-update; shift ;;');
    expect(sh.match(/colony-agent install [^\n]*\$ALLOW \$NOUPDATE/g)).toHaveLength(2);
    const ps1 = installPs1(builds);
    expect(ps1).toContain('[switch] $NoSelfUpdate');
    expect(ps1).toContain("if ($NoSelfUpdate) { $a += '--no-self-update' }");
  });

  it('refuse to run without bundled builds', () => {
    expect(installSh(null, null)).toContain("VERSION=''");
    expect(installPs1(null)).toContain("$sha256 = ''");
  });

  it('give PowerShell the Windows checksum', () => {
    expect(installPs1(builds)).toContain(`$sha256 = '${'b'.repeat(64)}'`);
  });

  it('never turn certificate verification off', () => {
    const sh = installSh(builds, pin);
    // The binary comes from Colony's own key (pinned) or a CA-verified proxy, and curl only.
    expect(sh).toContain(`SPKI_PIN='${pin.spkiPin}'`);
    expect(sh).toContain('curl -fsSLk --pinnedpubkey "sha256//$SPKI_PIN"');
    expect(sh).not.toMatch(/--no-check-certificate|--no-verify-peer|wget|fetch -q/);
    const ps = installPs1(builds);
    expect(ps).not.toContain('{ $true }');
    expect(ps).toContain('($errors -eq [Net.Security.SslPolicyErrors]::None) -or');
    expect(ps).toContain('-eq $pin');
  });

  it('say why a download failed instead of blaming the certificate', () => {
    const sh = installSh(builds, pin);
    expect(sh).toContain('5|6|7|28) fail "this host can\'t reach $SERVER.');
    const ps = installPs1(builds);
    expect(ps).toContain('from ${Server}: $($_.Exception.GetBaseException().Message)');
    expect(ps).toContain("$web.Headers.Add('User-Agent', 'colony-agent-install')");
  });

  it('let PowerShell 5.1 rerun after a failed install and confirm the service runs', () => {
    const ps = installPs1(builds);
    // `uninstall` only when the service exists (stderr from a native command is fatal there).
    expect(ps).toMatch(/if \(Get-Service -Name colony-agent -ErrorAction SilentlyContinue\) \{/);
    expect(ps).not.toContain('& $exe uninstall 2>$null');
    expect(ps).toContain('WaitForStatus([ServiceProcess.ServiceControllerStatus]::Running');
    // A real backslash in the path (a template literal would eat a single one).
    expect(ps).toContain("'Colony Agent\\agent.log'");
  });
});
