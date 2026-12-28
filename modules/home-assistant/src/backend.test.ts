import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import module, {
  celsius,
  shortName,
  type ClimateData,
  type LightsData,
  type SensorData,
  type SensorsData,
} from './backend.ts';
import { forget, sample } from './ha.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'ha.lan:8123';
const TOKEN = 'long-lived-token';

beforeEach(forget);

const home: WidgetIntegration = {
  id: 7,
  type: 'home-assistant.server',
  name: 'Home',
  // As copied from the browser.
  config: { url: `http://${HOST}/lovelace/0`, lowBattery: 15 },
  secrets: { token: TOKEN },
};

const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}) => ({
  entity_id,
  state: value,
  last_changed: '2026-12-23T10:00:00+00:00',
  attributes: { friendly_name: entity_id, ...attributes },
});
const F = { device_class: 'temperature', unit_of_measurement: '°F' };
const STATES = [
  state('light.kitchen_ceiling', 'on', {
    friendly_name: 'Kitchen Ceiling',
    supported_color_modes: ['color_temp'],
    brightness: 128,
    rgb_color: [255, 164, 82],
  }),
  state('light.kitchen_counter', 'off', {
    friendly_name: 'Kitchen counter',
    supported_color_modes: ['onoff'],
  }),
  state('light.kitchen', 'on', { entity_id: ['light.kitchen_ceiling', 'light.kitchen_counter'] }),
  state('light.porch', 'unavailable', { friendly_name: 'Porch' }),
  state('light.secret', 'on'),
  state('switch.desk', 'on', { friendly_name: 'Desk' }),
  state('sensor.kitchen_temperature', '71.6', { ...F, friendly_name: 'Kitchen Temperature' }),
  state('sensor.kitchen_fridge', '37', { ...F, friendly_name: 'Fridge temperature' }),
  state('sensor.kitchen_humidity', '45.4', {
    device_class: 'humidity',
    unit_of_measurement: '%',
  }),
  state('climate.bedroom', 'heat', {
    friendly_name: 'Bedroom thermostat',
    current_temperature: 68,
    temperature: 70,
    hvac_action: 'heating',
  }),
  state('sensor.attic_temperature', '50', { ...F, friendly_name: 'Attic Temperature' }),
  state('sensor.attic_humidity', '60', { device_class: 'humidity', unit_of_measurement: '%' }),
  state('binary_sensor.back_door', 'on', { friendly_name: 'Back door', device_class: 'door' }),
  state('binary_sensor.a_window', 'off', { friendly_name: 'A window', device_class: 'window' }),
  state('lock.front', 'locked', { friendly_name: 'Front' }),
  state('binary_sensor.leak', 'on', { friendly_name: 'Washer leak', device_class: 'moisture' }),
  state('binary_sensor.smoke', 'unavailable', { friendly_name: 'Smoke', device_class: 'smoke' }),
  state('sensor.door_battery', '9', {
    friendly_name: 'Back door Battery',
    device_class: 'battery',
    unit_of_measurement: '%',
  }),
  state('sensor.phone_battery_level', '4', {
    friendly_name: 'Phone Battery Level',
    device_class: 'battery',
    unit_of_measurement: '%',
  }),
  state('sensor.phone_battery_state', 'discharging', { friendly_name: 'Phone Battery State' }),
  state('sensor.washer', '1840.4', {
    friendly_name: 'Washer',
    device_class: 'power',
    unit_of_measurement: 'W',
  }),
  state('sensor.rack', '0.3', {
    friendly_name: 'Rack',
    device_class: 'power',
    unit_of_measurement: 'kW',
  }),
];
const ROOMS = {
  rooms: [
    [
      'Kitchen',
      [
        'light.kitchen_ceiling',
        'light.kitchen_counter',
        'light.kitchen',
        'sensor.kitchen_temperature',
        'sensor.kitchen_fridge',
        'sensor.kitchen_humidity',
      ],
    ],
    ['Bedroom', ['climate.bedroom']],
    ['Empty', []],
  ],
  hidden: ['light.secret'],
};

type Answer = { status?: number; body?: string };
function setup(
  over: (req: FakeHttpRequest, url: URL) => Answer | undefined = () => undefined,
  states: unknown[] = STATES,
) {
  const seen: { path: string; body: Json }[] = [];
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      const url = new URL(req.url);
      seen.push({
        path: url.pathname,
        body: req.body ? (JSON.parse(req.body) as Json) : null,
      });
      const custom = over(req, url);
      if (custom) return custom;
      if (req.headers?.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: '' };
      if (url.pathname === '/api/states') return { body: JSON.stringify(states) };
      if (url.pathname === '/api/template') return { body: JSON.stringify(ROOMS) };
      if (url.pathname === '/api/config') {
        return { body: '{"version":"2026.12.3","unit_system":{"temperature":"°F"}}' };
      }
      if (url.pathname.startsWith('/api/services/')) return { body: '[]' };
      if (url.pathname.startsWith('/api/history/period/')) {
        const from = Date.parse(decodeURIComponent(url.pathname.split('/').at(-1)!));
        const at = (h: number) => new Date(from + h * 3600_000).toISOString();
        return {
          body: JSON.stringify(
            url.searchParams
              .get('filter_entity_id')!
              .split(',')
              .map((entity_id) => [
                { entity_id, state: '50', last_changed: at(0) },
                { state: 'unavailable', last_changed: at(6) },
                { state: '68', last_changed: at(12) },
              ]),
          ),
        };
      }
      return { status: 404, body: '' };
    },
  });
  const count = (path: string) => seen.filter((s) => s.path.startsWith(path)).length;
  return { core, seen, count };
}

describe('lights', () => {
  it('shows them by room, with color and brightness, without groups and hidden ones', async () => {
    const { core } = setup();
    const d = (await core.widget('lights', {}, home)) as LightsData;
    expect(d).toMatchObject({ integrationId: 7, on: 1, total: 3 });
    expect(d.rooms.map((r) => [r.name, r.lights.map((l) => l.name)])).toEqual([
      ['Kitchen', ['Ceiling', 'Counter']],
      [null, ['Porch']],
    ]);
    expect(d.rooms[0]!.lights[0]).toMatchObject({
      on: true,
      dims: true,
      level: 50,
      color: 'rgb(255, 164, 82)',
    });
    expect(d.rooms[0]!.lights[1]).toMatchObject({ on: false, dims: false, level: null });
    expect(d.rooms[1]!.lights[0]!.gone).toBe(true);
  });

  it('keeps a group whose own lights are hidden', async () => {
    const { core } = setup(
      undefined,
      STATES.filter((s) => !s.entity_id.startsWith('light.kitchen_')),
    );
    const d = (await core.widget('lights', { room: 'kitchen' }, home)) as LightsData;
    expect(d.rooms.flatMap((r) => r.lights.map((l) => l.id))).toEqual(['light.kitchen']);
  });

  it('shows the chosen ones in their order, switches included', async () => {
    const { core } = setup();
    const entities = ['switch.desk', 'light.kitchen_ceiling', 'light.nope'];
    const d = (await core.widget('lights', { entities }, home)) as LightsData;
    expect(d.rooms).toHaveLength(1);
    expect(d.rooms[0]!.lights.map((l) => l.name)).toEqual(['Desk', 'Kitchen Ceiling']);
    await expect(core.widget('lights', { entities: ['light.nope'] }, home)).rejects.toThrow(
      'has no light.nope',
    );
  });

  it('switches and dims, and looks again afterwards', async () => {
    const { core, seen, count } = setup();
    await core.widget('lights', {}, home);
    const params = { entities: ['light.kitchen_ceiling', 'switch.desk'], on: true, brightness: 40 };
    const r = await core.action('turn', 'integration:7', params, home);
    expect(r).toMatchObject({ ok: true });
    expect(seen.filter((s) => s.path.startsWith('/api/services'))).toEqual([
      {
        path: '/api/services/light/turn_on',
        body: { entity_id: ['light.kitchen_ceiling'], brightness_pct: 40 },
      },
      { path: '/api/services/switch/turn_on', body: { entity_id: ['switch.desk'] } },
    ]);
    await core.widget('lights', {}, home);
    expect(count('/api/states')).toBe(2);
  });

  it('says so when a light is out of reach', async () => {
    const { core, count } = setup();
    const params = { entities: ['light.porch'], on: true };
    expect(await core.action('turn', 'integration:7', params, home)).toMatchObject({
      ok: false,
    });
    expect(count('/api/services')).toBe(0);
  });

  it('turns on a scene and a light for an automation, found by name', async () => {
    const { core, seen } = setup(undefined, [
      ...STATES,
      { entity_id: 'scene.movie_night', state: 'unknown', attributes: { friendly_name: 'Movie' } },
    ]);
    await core.widget('lights', {}, home);
    const [scene] = await core.lookup('scenes', 'mov');
    expect(scene!.value).toEqual({ name: 'Movie', scene: 'scene.movie_night' });
    expect(await core.action('scene', 'integration:7', scene!.value, home)).toMatchObject({
      ok: true,
    });
    const gone = { name: 'Old', scene: 'scene.old' };
    expect(await core.action('scene', 'integration:7', gone, home)).toMatchObject({ ok: false });

    const [light] = await core.lookup('lights', 'ceiling');
    const params = { ...light!.value, to: 'off' };
    expect(await core.action('light', 'integration:7', params, home)).toMatchObject({ ok: true });
    expect(seen.filter((s) => s.path.startsWith('/api/services'))).toEqual([
      { path: '/api/services/scene/turn_on', body: { entity_id: 'scene.movie_night' } },
      { path: '/api/services/light/turn_off', body: { entity_id: ['light.kitchen_ceiling'] } },
    ]);
  });

  it('only takes lights and switches', () => {
    const items = manifest.actions![0]!.paramsSchema as unknown as {
      properties: { entities: { items: { pattern: string } } };
    };
    const pattern = new RegExp(items.properties.entities.items.pattern);
    expect(pattern.test('light.a')).toBe(true);
    expect(pattern.test('lock.front')).toBe(false);
  });
});

describe('temperatures', () => {
  it('has one per room in Celsius, leaves the fridge out and pairs humidity', async () => {
    const { core } = setup();
    const { rooms } = (await core.widget('climate', {}, home)) as ClimateData;
    expect(rooms.map((r) => r.name)).toEqual(['Attic', 'Bedroom', 'Kitchen']);
    const [attic, bedroom, kitchen] = rooms;
    expect(attic).toMatchObject({ humidity: 60 });
    expect(attic!.temperature).toBeCloseTo(10);
    expect(bedroom).toMatchObject({ action: 'heating', points: [] });
    expect(bedroom!.temperature).toBeCloseTo(20);
    expect(bedroom!.target).toBeCloseTo(21.11, 1);
    expect(kitchen!.temperature).toBeCloseTo(22);
    expect(kitchen!.humidity).toBe(45.4);
    expect(kitchen!.points).toHaveLength(49);
    expect(kitchen!.points[0]![1]).toBeCloseTo(10);
    expect(kitchen!.points[20]![1]).toBeNull();
    expect(kitchen!.points[48]![1]).toBeCloseTo(20);
  });

  it('works without rooms and without history', async () => {
    const { core, count } = setup((_req, url) =>
      url.pathname === '/api/template'
        ? { status: 401 }
        : url.pathname.startsWith('/api/history')
          ? { status: 404 }
          : undefined,
    );
    const { rooms } = (await core.widget('climate', {}, home)) as ClimateData;
    expect(rooms.map((r) => r.name)).toEqual(['Attic', 'Bedroom thermostat', 'Kitchen']);
    await expect(core.widget('climate', { room: 'Kitchen' }, home)).rejects.toThrow(
      'administrator',
    );
    // Home Assistant counts each refusal as a failed sign-in.
    await core.integrationTest('server', home.config, home.secrets);
    expect(count('/api/template')).toBe(1);
  });

  it('converts units', () => {
    expect(celsius(212, '°F')).toBeCloseTo(100);
    expect(celsius(273.15, 'K')).toBeCloseTo(0);
    expect(celsius(21, '°C')).toBe(21);
    expect(celsius(null, '°C')).toBeNull();
  });
});

describe('sensors', () => {
  it('puts what is up first, and an alarm that does not answer above a quiet one', async () => {
    const { core } = setup();
    const d = (await core.widget('sensors', {}, home)) as SensorsData;
    expect(d.groups.map((g) => [g.title, g.items.map((i) => [i.name, i.text, i.tone])])).toEqual([
      [
        'Alarms',
        [
          ['Washer leak', 'Wet', 'bad'],
          ['Smoke', 'No answer', 'warn'],
        ],
      ],
      [
        'Doors and windows',
        [
          ['Back door', 'Open', 'active'],
          ['A window', 'Closed', 'plain'],
          ['Front', 'Locked', 'plain'],
        ],
      ],
    ]);
  });

  it('sorts batteries by charge and power by use', async () => {
    const { core } = setup();
    const b = (await core.widget('sensors', { show: 'battery' }, home)) as SensorsData;
    expect(b.groups[0]!.items.map((i) => [i.text, i.level, i.tone])).toEqual([
      ['4%', 4, 'warn'],
      ['9%', 9, 'warn'],
    ]);
    const p = (await core.widget('sensors', { show: 'power' }, home)) as SensorsData;
    expect(p.groups[0]!.items.map((i) => i.text)).toEqual(['1,840 W', '0.3 kW']);
  });

  it('shows one sensor with its history', async () => {
    const { core } = setup();
    const options = { entity: 'sensor.kitchen_temperature', hours: 24 };
    const d = (await core.widget('sensor', options, home)) as SensorData;
    expect(d).toMatchObject({ text: '22 °C', unit: '°C', percent: false, hours: 24 });
    expect(d.points.at(-1)![1]).toBeCloseTo(20);
    const door = { entity: 'binary_sensor.back_door' };
    expect(await core.widget('sensor', door, home)).toMatchObject({ text: 'Open', points: [] });
    await expect(core.widget('sensor', {}, home)).rejects.toThrow('Choose a sensor');
  });

  it('finds sensors and rooms for the settings', async () => {
    const { core } = setup();
    await core.widget('sensors', {}, home);
    expect(await core.lookup('entities', 'kitchen temp')).toEqual([
      {
        label: 'Kitchen Temperature',
        detail: 'Kitchen · 22 °C · sensor.kitchen_temperature',
        value: { name: 'Kitchen Temperature', entity: 'sensor.kitchen_temperature' },
      },
    ]);
    expect(await core.lookup('rooms', 'bed')).toEqual([
      { label: 'Bedroom', value: { room: 'Bedroom' } },
    ]);
  });
});

describe('needs attention', () => {
  it('lists alarms and low batteries, but not a phone', async () => {
    const { core } = setup();
    expect(await core.attention([home])).toEqual([
      {
        key: '7:binary_sensor.leak',
        title: 'Water detected: Washer leak',
        severity: 'critical',
        since: '2026-12-23T10:00:00+00:00',
      },
      {
        key: '7:sensor.door_battery',
        title: 'Battery low: Back door (9%)',
        severity: 'warning',
      },
    ]);
  });
});

describe('the connection', () => {
  const test = (core: ReturnType<typeof setup>['core'], secrets = home.secrets) =>
    core.integrationTest('server', home.config, secrets);

  it('says what it found', async () => {
    const { core } = setup();
    expect(await test(core)).toEqual({
      state: 'up',
      reason: 'Home Assistant 2026.12.3: 4 lights, 14 sensors, 2 rooms.',
    });
  });

  it('tries a refused token once, and a new one right away', async () => {
    const { core, count } = setup();
    const bad = { token: 'wrong-token' };
    expect(await test(core, bad)).toMatchObject({
      state: 'down',
      reason: expect.stringContaining('refused the access token'),
    });
    await test(core, bad);
    expect(count('/api/')).toBe(1);
    expect(await test(core)).toMatchObject({ state: 'up' });
  });

  it('explains a block and something else at the address', async () => {
    expect(await test(setup(() => ({ status: 403 })).core)).toMatchObject({
      reason: expect.stringContaining('ip_bans.yaml'),
    });
    forget();
    expect(await test(setup(() => ({ body: '<html>' })).core)).toMatchObject({
      reason: expect.stringContaining('no Home Assistant'),
    });
  });

  it('asks once for widgets that refresh together', async () => {
    const { core, count } = setup();
    await Promise.all(['lights', 'climate', 'sensors'].map((w) => core.widget(w, {}, home)));
    expect(count('/api/states')).toBe(1);
    expect(count('/api/template')).toBe(1);
  });
});

it('samples what a state was at each moment', () => {
  const changes = [
    { at: 5, value: 1 },
    { at: 12, value: 2 },
    { at: 13, value: 3 },
  ];
  expect(sample(changes, 0, 20_000, 2)).toEqual([
    [0, null],
    [10, 3],
    [20, 3],
  ]);
});

it('leaves the room out of a name under its heading', () => {
  expect(shortName('Kitchen ceiling', 'Kitchen')).toBe('Ceiling');
  expect(shortName('Kitchenette', 'Kitchen')).toBe('Kitchenette');
  expect(shortName('Kitchen', 'Kitchen')).toBe('Kitchen');
});

it('has sample data for every widget', async () => {
  const mock = (module as unknown as { mock: { widgets: Record<string, (o: object) => unknown> } })
    .mock.widgets;
  for (const w of manifest.widgets!) expect(mock[w.id]!({})).toBeTruthy();
});
