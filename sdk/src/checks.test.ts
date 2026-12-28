import { describe, expect, it } from 'vitest';
import { parseCheckUrl, parseDnsServer, parseDnsServers } from './checks.ts';
import { defineModule } from './module.ts';
import { createFakeCore } from './testing.ts';

describe('parseCheckUrl', () => {
  it('reads and normalizes every kind', () => {
    const url = (s: string) => {
      const t = parseCheckUrl(s);
      return 'error' in t ? t : [t.kind, t.url];
    };
    expect(url('HTTPS://Nas.lan')).toEqual(['http', 'https://nas.lan/']);
    expect(url('ping://NAS.lan/')).toEqual(['ping', 'ping://nas.lan']);
    expect(url('ping://[FE80::1]')).toEqual(['ping', 'ping://[fe80::1]']);
    expect(url('tcp://my_nas:022')).toEqual(['tcp', 'tcp://my_nas:22']);
    expect(url('dns:///Example.com.')).toEqual(['dns', 'dns:///example.com?type=A']);
    expect(url('dns://192.168.1.2:53/_x.example.com?type=txt')).toEqual([
      'dns',
      'dns://192.168.1.2/_x.example.com?type=TXT',
    ]);
    expect(parseCheckUrl('dns://pihole.lan:5353/example.com?type=MX')).toMatchObject({
      name: 'example.com',
      type: 'MX',
      server: { host: 'pihole.lan', port: 5353 },
    });
    // Reading a normalized address changes nothing.
    for (const s of ['tcp://[::1]:22', 'dns://[::1]:54/a.b?type=A', 'ping://10.0.0.1'])
      expect(url(s)).toMatchObject([expect.any(String), s]);
  });

  it('refuses what cannot be checked', () => {
    for (const s of [
      'nas.lan',
      'ftp://nas.lan',
      'http://me:secret@nas.lan',
      'ping://',
      'ping://-c',
      'ping://nas.lan:80',
      'ping://nas.lan/x',
      'ping://a$b',
      'tcp://nas.lan',
      'tcp://nas.lan:0',
      'tcp://nas.lan:70000',
      'dns://192.168.1.2',
      'dns:///a b',
      'dns:///example.com?type=ANY',
    ])
      expect(parseCheckUrl(s), s).toHaveProperty('error');
  });
});

describe('parseDnsServer', () => {
  it('reads IP addresses with an optional port, and nothing else', () => {
    const text = (s: string) => parseDnsServer(s)?.text ?? null;
    expect(text(' 192.168.1.2 ')).toBe('192.168.1.2');
    expect(text('192.168.1.2:53')).toBe('192.168.1.2');
    expect(text('192.168.1.2:5353')).toBe('192.168.1.2:5353');
    expect(text('FD00:0::2')).toBe('fd00::2');
    expect(text('[fd00::2]:5353')).toBe('[fd00::2]:5353');
    expect(parseDnsServer('[fd00::2]:5353')).toMatchObject({ host: 'fd00::2', port: 5353 });
    for (const s of [
      '',
      'pihole.lan',
      '999.1.1.1',
      '1.2.3',
      '1.2.3.4:0',
      '1.2.3.4:70000',
      'fd00::2::1',
      'http://1.2.3.4',
      '1.2.3.4/x',
    ])
      expect(text(s), s).toBeNull();
  });
});

describe('parseDnsServers', () => {
  it('reads a list in order, without doubles, and refuses it when one is wrong', () => {
    const text = (s: string) => parseDnsServers(s)?.text ?? null;
    expect(text('10.0.0.2')).toBe('10.0.0.2');
    expect(text(' 10.0.0.3,10.0.0.2:53  [fd00::2]:5353, 10.0.0.2 ,')).toBe(
      '10.0.0.3, 10.0.0.2, [fd00::2]:5353',
    );
    for (const s of ['', ' , ', '10.0.0.2, pihole', '1.1.1.1 1.1.1.2 1.1.1.3 1.1.1.4 1.1.1.5'])
      expect(text(s), s).toBeNull();
  });
});

describe('the fake core', () => {
  it('takes the same addresses as the core', async () => {
    const { sdk } = createFakeCore(defineModule({}), {
      manifest: { id: 'x', permissions: { checks: true } },
    });
    expect(await sdk.checks.watch('a', { url: 'tcp://NAS.lan:22' })).toMatchObject({
      url: 'tcp://nas.lan:22',
      state: 'up',
      httpStatus: null,
    });
    await expect(sdk.checks.watch('a', { url: 'tcp://nas.lan' })).rejects.toMatchObject({
      code: 'ERR_INVALID',
    });
    expect(
      await sdk.checks.watch('b', { url: 'ping://nas.lan', dnsServer: '10.0.0.2:53' }),
    ).toMatchObject({ dnsServer: '10.0.0.2' });
    await expect(
      sdk.checks.watch('b', { url: 'ping://nas.lan', dnsServer: 'pihole' }),
    ).rejects.toMatchObject({ code: 'ERR_INVALID' });
    await expect(sdk.checks.http('a', { url: 'ping://nas.lan' })).rejects.toMatchObject({
      code: 'ERR_INVALID',
    });
  });
});
