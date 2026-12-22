import { describe, expect, it } from 'vitest';
import { enableCommand } from './AgentReads.js';

describe('enableCommand', () => {
  it('is the settings command on an installed agent', () => {
    expect(enableCommand({ os: 'linux', container: false }, 'disks')).toBe(
      'sudo colony-agent settings --disks on',
    );
    expect(enableCommand({ os: 'freebsd', container: false }, 'ups')).toBe(
      'sudo colony-agent settings --ups on',
    );
    expect(enableCommand({ os: 'windows', container: false }, 'ups')).toBe(
      '& "$env:ProgramFiles\\Colony Agent\\colony-agent.exe" settings --ups on',
    );
  });

  it('is an environment variable for the Docker agent', () => {
    expect(enableCommand({ os: 'linux', container: true }, 'speedtest')).toBe(
      '-e COLONY_SPEEDTEST=1',
    );
  });
});
