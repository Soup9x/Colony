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

describe('install scripts', () => {
  it('embed the version and every checksum, and parse as sh', () => {
    const sh = installSh(builds);
    expect(sh).toContain("VERSION='1.2.3'");
    expect(sh).toContain(`linux amd64 ${'a'.repeat(64)}`);
    expect(() => execFileSync('sh', ['-n'], { input: sh })).not.toThrow();
  });

  it('refuse to run without bundled builds', () => {
    expect(installSh(null)).toContain("VERSION=''");
    expect(installPs1(null)).toContain("$sha256 = ''");
  });

  it('give PowerShell the Windows checksum', () => {
    expect(installPs1(builds)).toContain(`$sha256 = '${'b'.repeat(64)}'`);
  });
});
