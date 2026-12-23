import { describe, expect, it } from 'vitest';
import { envLines, isPrivate, originOf, request, settingsText, userSettings } from './setup.ts';

const T = { colony: 'https://colony.example', id: 'box1', token: 'secret' };

describe('setup', () => {
  it('writes settings Claude Code reads', () => {
    const s = userSettings(T, true);
    expect(JSON.parse(settingsText(T, true))).toEqual(s);
    expect(s.env).toMatchObject({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://colony.example/api/v1/inbox/box1',
      OTEL_EXPORTER_OTLP_HEADERS: 'X-Colony-Token=secret',
    });
    expect(s.hooks.Stop![0]!.hooks[0]).toMatchObject({
      url: 'https://colony.example/api/v1/inbox/box1/hook',
      headers: { 'X-Colony-Token': 'secret' },
    });
    expect(s.statusLine.command).toMatch(/^curl\.exe .*\/box1\/status$/);
    expect(userSettings(T, false).statusLine.command).toMatch(/^curl /);
    expect(request(T, false)).toContain('~/.claude/settings.json');
  });
  it('never asks Claude Code to send prompts or tool details', () => {
    expect(envLines(T)).not.toMatch(/LOG_USER_PROMPTS|LOG_TOOL|LOG_ASSISTANT|LOG_RAW/);
  });
  it('reads an address', () => {
    expect(originOf('colony.example/b/home')).toBe('https://colony.example');
    expect(originOf('http://nas:8420')).toBe('http://nas:8420');
    expect(originOf('ftp nope')).toBeNull();
  });
  it('knows addresses that only work at home', () => {
    const home = [
      'http://nas:8420',
      'http://192.168.1.4',
      'https://c.lan',
      'http://[fd00::1]',
      'http://100.64.0.3',
      'http://172.20.0.1',
    ];
    expect(home.filter((a) => !isPrivate(a))).toEqual([]);
    const out = ['https://colony.example', 'https://1.1.1.1', 'http://172.32.0.1'];
    expect(out.filter(isPrivate)).toEqual([]);
  });
});
