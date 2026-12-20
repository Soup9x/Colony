import { describe, expect, it } from 'vitest';
import { deviceCell, deviceCells, type DeviceColumnInfo } from './contributions.js';

const col = (id: string): DeviceColumnInfo => ({
  id,
  title: id,
  provider: 'stats',
  key: `hosts.${id}`,
  moduleId: 'hosts',
});

describe('device columns', () => {
  it('keeps only what a cell may hold', () => {
    expect(deviceCell(null)).toBeNull();
    expect(deviceCell({ meter: { value: 5 } })).toBeNull(); // no text
    expect(
      deviceCell({
        text: 'x'.repeat(100),
        meter: { value: 42, max: 'lots', warn: 80, crit: Number.NaN },
        stale: 'yes',
        title: 'hi',
        html: '<b>no</b>',
      }),
    ).toEqual({ text: 'x'.repeat(60), meter: { value: 42, warn: 80 }, title: 'hi' });
    expect(deviceCell({ text: 'a', meter: { value: Infinity }, stale: true })).toEqual({
      text: 'a',
      stale: true,
    });
  });

  it('keeps only the asked devices and the provider own columns, by column key', () => {
    const cells = deviceCells(
      {
        1: { cpu: { text: '5%' }, mem: { text: '6%' }, other: { text: 'not ours' } },
        2: { cpu: 'nope' },
        9: { cpu: { text: 'not asked' } },
      },
      [col('cpu'), col('mem')],
      new Set([1, 2]),
    );
    expect(cells).toEqual({
      'hosts.cpu': { 1: { text: '5%' } },
      'hosts.mem': { 1: { text: '6%' } },
    });
    expect(deviceCells([1, 2], [col('cpu')], new Set([1]))).toEqual({});
  });
});
