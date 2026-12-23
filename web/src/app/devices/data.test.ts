import { describe, expect, it } from 'vitest';
import { agentCommands, agentServer, parseAddress } from './commands.js';

const commands = (...a: Parameters<typeof agentCommands>) => agentCommands(...a)!;

const conn = {
  fingerprint: 'ab'.repeat(32),
  spkiPin: 'ZEl7bl6qADVHfrksfFATBwXac7n00z0GGnzqbyunrLI=',
  dockerImage: 'ghcr.io/soup9x/colony-agent:1.2.0',
  collectors: [] as string[],
};

/** LAN over plain HTTP, the same on port 80, a public name behind a proxy, and an IPv6 LAN. */
const ADDRESSES = [
  ['http://192.168.1.5:8080', 'https://192.168.1.5:8080'],
  ['http://nas.lan', 'https://nas.lan:80'],
  ['https://colony.example.com', 'https://colony.example.com'],
  ['http://[fd00::5]:8080', 'https://[fd00::5]:8080'],
] as const;

describe('agent install commands', () => {
  it.each(ADDRESSES)(
    'for %s: every command carries the fingerprint and connects to %s',
    (address, server) => {
      const c = commands(address, conn, 'cet_abc', false);
      expect(c.server).toBe(server);
      expect(c.pinned).toBe(true);
      // Linux / FreeBSD
      expect(c.linux).toContain(`'${server}/agent/install.sh'`);
      expect(c.linux).toContain(`--server '${server}'`);
      expect(c.linux).toContain(`--fingerprint ${conn.fingerprint}`);
      // Windows: the script download and the installer both get it.
      expect(c.windows).toContain(`-eq '${conn.fingerprint}'`);
      expect(c.windows).toContain(`'${server}/agent/install.ps1'`);
      expect(c.windows).toContain(
        `Install-ColonyAgent -Server '${server}' -Token 'cet_abc' -Fingerprint '${conn.fingerprint}'`,
      );
      // Docker
      expect(c.docker).toContain(`-e COLONY_SERVER='${server}'`);
      expect(c.docker).toContain(`-e COLONY_FINGERPRINT=${conn.fingerprint}`);
      expect(c.docker).toContain('ghcr.io/soup9x/colony-agent:1.2.0');
      // No command turns verification off: curl's -k only ever comes with the pin, and
      // PowerShell accepts Windows' own verification or the fingerprint, nothing else.
      if (c.linux.includes('-k'))
        expect(c.linux).toContain(`--pinnedpubkey 'sha256//${conn.spkiPin}'`);
      expect(c.windows).not.toMatch(/\{ ?\$true ?\}/);
      expect(c.windows).toContain("($e -eq 'None') -or");
    },
  );

  it('pin curl to Colony’s key on its own port, and use normal checks through a proxy', () => {
    expect(commands('http://192.168.1.5:8080', conn, 'cet_abc', false).linux).toBe(
      `curl -fsSLk --pinnedpubkey 'sha256//${conn.spkiPin}' 'https://192.168.1.5:8080/agent/install.sh'` +
        ` | sudo sh -s -- --server 'https://192.168.1.5:8080' --token 'cet_abc' --fingerprint ${conn.fingerprint}`,
    );
    expect(commands('https://colony.example.com', conn, 'cet_abc', true).linux).toBe(
      `curl -fsSL 'https://colony.example.com/agent/install.sh' | sudo sh -s -- --server 'https://colony.example.com'` +
        ` --token 'cet_abc' --fingerprint ${conn.fingerprint} --allow-actions`,
    );
  });

  it('pass the actions opt-in to every platform', () => {
    const c = commands('http://192.168.1.5:8080', conn, 'cet_abc', true);
    expect(c.linux).toContain('--allow-actions');
    expect(c.windows).toContain('-AllowActions');
    expect(c.docker).toContain('-e COLONY_ALLOW_ACTIONS=1');
  });

  it('turn self-update off on request, and say nothing when it stays on', () => {
    const on = commands('http://192.168.1.5:8080', conn, 'cet_abc', false);
    expect(on.linux).not.toContain('self-update');
    expect(on.windows).not.toContain('NoSelfUpdate');
    const off = commands('http://192.168.1.5:8080', conn, 'cet_abc', false, false);
    expect(off.linux).toMatch(/ --no-self-update$/);
    expect(off.windows).toMatch(/ -NoSelfUpdate$/);
    // A Docker agent never updates itself; it follows its image.
    expect(off.docker).toBe(on.docker);
  });

  it('give the Docker agent the Docker socket only when the docker collector is needed', () => {
    const without = commands('http://192.168.1.5:8080', conn, 'cet_abc', false);
    expect(without.dockerSocket).toBe(false);
    expect(without.docker).not.toContain('docker.sock');
    const withDocker = commands(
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

  it('the Windows command explains a failed download and runs nothing but the installer', () => {
    const { windows } = commands('https://colony.example.com', conn, 'cet_abc', false);
    expect(windows).toContain("if ($i -notlike '# Colony agent installer*')");
    expect(windows).toContain(
      "throw 'Couldn''t get the installer from https://colony.example.com.",
    );
    expect(windows.indexOf('throw')).toBeLessThan(windows.indexOf('iex $i'));
    expect(windows).toContain("$w.Headers.Add('User-Agent', 'colony-agent-install')");
  });

  it('takes an address without a scheme as http and half-typed ones as no address', () => {
    expect(parseAddress('colony.lan:8080')?.href).toBe('http://colony.lan:8080/');
    expect(agentServer(' 192.168.1.5:8080 ')).toBe('https://192.168.1.5:8080');
    for (const bad of ['', 'http://', 'https:/', 'ftp://colony.lan', 'a b'])
      expect(agentCommands(bad, conn, 'cet_abc', false), bad).toBeNull();
  });

  it('agentServer keeps the port, which carries both HTTP and Colony’s TLS', () => {
    expect(agentServer('http://10.0.0.2:18191/some/page')).toBe('https://10.0.0.2:18191');
  });
});
