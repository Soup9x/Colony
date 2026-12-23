import type { Entity, Home, Point } from './ha.ts';

/** Sample data for mock mode (module development and screenshots). */

type Row = [
  id: string,
  room: string | null,
  name: string,
  state: string,
  kind?: string | null,
  unit?: string | null,
  attributes?: Record<string, unknown>,
];

const lamp = (percent: number, rgb: [number, number, number]) => ({
  supported_color_modes: ['color_temp', 'xy'],
  brightness: Math.round(percent * 2.55),
  rgb_color: rgb,
});
const dims = { supported_color_modes: ['brightness'] };
const WARM: [number, number, number] = [255, 187, 108];
const C = '°C';

const ROWS: Row[] = [
  ['sensor.living_temperature', 'Living room', 'Living room temperature', '21.4', 'temperature', C],
  ['light.living_ceiling', 'Living room', 'Ceiling', 'on', null, null, lamp(80, WARM)],
  ['light.living_floor', 'Living room', 'Floor lamp', 'on', null, null, lamp(45, [255, 138, 72])],
  ['light.living_tv', 'Living room', 'Behind the TV', 'on', null, null, lamp(60, [96, 104, 255])],
  ['light.living_shelf', 'Living room', 'Bookshelf', 'off', null, null, dims],
  ['light.kitchen_ceiling', 'Kitchen', 'Ceiling', 'on', null, null, lamp(100, [255, 226, 190])],
  ['light.kitchen_counter', 'Kitchen', 'Counter', 'off', null, null, dims],
  ['light.bedroom_ceiling', 'Bedroom', 'Ceiling', 'off', null, null, dims],
  ['light.bedroom_bedside', 'Bedroom', 'Bedside', 'on', null, null, lamp(20, [255, 96, 120])],
  ['light.garden_path', 'Garden', 'Path', 'unavailable'],
  ['sensor.living_humidity', 'Living room', 'Living room humidity', '44', 'humidity', '%'],
  [
    'climate.living',
    'Living room',
    'Living room thermostat',
    'heat',
    null,
    null,
    { hvac_action: 'heating', temperature: 22, current_temperature: 21.2 },
  ],
  ['sensor.kitchen_temperature', 'Kitchen', 'Kitchen temperature', '22.8', 'temperature', C],
  ['sensor.kitchen_humidity', 'Kitchen', 'Kitchen humidity', '51', 'humidity', '%'],
  ['sensor.bedroom_temperature', 'Bedroom', 'Bedroom temperature', '18.6', 'temperature', C],
  ['sensor.bedroom_humidity', 'Bedroom', 'Bedroom humidity', '48', 'humidity', '%'],
  ['sensor.garage_temperature', 'Garage', 'Garage temperature', '11.9', 'temperature', C],
  ['sensor.garden_temperature', 'Garden', 'Garden temperature', '3.7', 'temperature', C],
  ['sensor.garden_humidity', 'Garden', 'Garden humidity', '82', 'humidity', '%'],
  ['binary_sensor.basement_leak', 'Basement', 'Water heater', 'off', 'moisture'],
  ['binary_sensor.kitchen_smoke', 'Kitchen', 'Kitchen smoke detector', 'off', 'smoke'],
  ['lock.front_door', 'Hallway', 'Front door', 'locked'],
  ['cover.garage_door', 'Garage', 'Garage door', 'open', 'garage'],
  ['binary_sensor.back_door', 'Kitchen', 'Back door', 'off', 'door'],
  ['binary_sensor.bedroom_window', 'Bedroom', 'Bedroom window', 'on', 'window'],
  ['binary_sensor.hall_motion', 'Hallway', 'Hallway motion', 'off', 'motion'],
  ['binary_sensor.garden_motion', 'Garden', 'Garden motion', 'on', 'motion'],
  ['sensor.back_door_battery', 'Kitchen', 'Back door battery', '9', 'battery', '%'],
  ['sensor.hall_motion_battery', 'Hallway', 'Hallway motion battery', '64', 'battery', '%'],
  ['sensor.bedroom_window_battery', 'Bedroom', 'Bedroom window battery', '87', 'battery', '%'],
  ['sensor.washer_power', 'Basement', 'Washer', '1840', 'power', 'W'],
  ['sensor.rack_power', 'Basement', 'Server rack', '312', 'power', 'W'],
  ['sensor.house_energy', null, 'House today', '14.2', 'energy', 'kWh'],
];

export function mockHome(): Home {
  return {
    roomsKnown: true,
    entities: ROWS.map(
      ([id, room, name, state, kind = null, unit = null, attributes = {}], n): Entity => ({
        id,
        domain: id.split('.')[0]!,
        name,
        state,
        kind,
        unit,
        room,
        changedAt: new Date(Date.now() - (n * 17 + 4) * 60_000).toISOString(),
        attributes,
      }),
    ),
  };
}

/** A day that is coldest before dawn; `n` makes each room a little different. */
export function mockPoints(hours: number, steps: number, n: number): Point[] {
  const now = Math.round(Date.now() / 1000);
  return Array.from({ length: steps + 1 }, (_, i): Point => {
    const at = now - Math.round((hours * 3600 * (steps - i)) / steps);
    const day = Math.sin((at / 86400) * 2 * Math.PI - 2 - n * 0.4);
    return [at, Math.round((19 + (n % 3) + day * 1.6 + Math.sin(i * 0.9 + n) * 0.2) * 10) / 10];
  });
}
