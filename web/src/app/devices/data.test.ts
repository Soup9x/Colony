import { describe, expect, it } from 'vitest';
import { agentCommands } from './data.js';

const conn = {
  fingerprint: 'ab'.repeat(32),
  spkiPin: 'ZEl7bl6qADVHfrksfFATBwXac7n00z0GGnzqbyunrLI=',
  dockerImage: 'ghcr.io/soup9x/colony-agent:1.2.0',
  collectors: [] as string[],
};

describe('agent install commands', () => {
  it('pin Colony’s certificate on a plain-HTTP install, same host and port', () => {
    const c = agentCommands('http://192.168.1.5:8080', conn, 'cet_abc', false);
    expect(c.server).toBe('https://192.168.1.5:8080');
    expect(c.pinned).toBe(true);
    expect(c.linux).toBe(
      `curl -fsSLk --pinnedpubkey 'sha256//${conn.spkiPin}' 'https://192.168.1.5:8080/agent/install.sh'` +
        ` | sudo sh -s -- --server 'https://192.168.1.5:8080' --token 'cet_abc' --fingerprint ${conn.fingerprint}`,
    );
    expect(c.windows).toContain(`-eq '${conn.fingerprint}'`);
    expect(c.windows).toContain(
      `Install-ColonyAgent -Server 'https://192.168.1.5:8080' -Token 'cet_abc' -Fingerprint '${conn.fingerprint}'`,
    );
    expect(c.docker).toContain(`-e COLONY_FINGERPRINT=${conn.fingerprint}`);
    expect(c.docker).toContain('ghcr.io/soup9x/colony-agent:1.2.0');
  });

  it('use normal certificate checks behind an HTTPS reverse proxy', () => {
    const c = agentCommands('https://colony.example.com', conn, 'cet_abc', true);
    expect(c.server).toBe('https://colony.example.com');
    expect(c.pinned).toBe(false);
    expect(c.linux).toBe(
      `curl -fsSL 'https://colony.example.com/agent/install.sh' | sudo sh -s -- --server 'https://colony.example.com' --token 'cet_abc' --allow-actions`,
    );
    expect(c.windows).not.toContain('ServerCertificateValidationCallback');
    expect(c.windows).toContain('-AllowActions');
    expect(c.docker).toContain('-e COLONY_ALLOW_ACTIONS=1');
    expect(c.docker).not.toContain('FINGERPRINT');
  });

  it('give the Docker agent the Docker socket only when the docker collector is needed', () => {
    const without = agentCommands('http://192.168.1.5:8080', conn, 'cet_abc', false);
    expect(without.dockerSocket).toBe(false);
    expect(without.docker).not.toContain('docker.sock');
    const withDocker = agentCommands(
      'http://192.168.1.5:8080',
      { ...conn, collectors: ['docker'] },
      'cet_abc',
      false,
    );
    expect(withDocker.dockerSocket).toBe(true);
    expect(withDocker.docker).toContain('-v /var/run/docker.sock:/var/run/docker.sock');
    // The image stays last, after every option.
    expect(withDocker.docker.trimEnd().endsWith('ghcr.io/soup9x/colony-agent:1.2.0')).toBe(true);
  });
});
