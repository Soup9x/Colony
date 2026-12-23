import type { Sdk } from '@colony/sdk';
import { columns } from './columns.ts';
import { paced } from './google.ts';
import { describe, expect, it } from 'vitest';
import { addMonths, parseQuick } from './quick.ts';
import { daysFrom, describeRule, parseRule, untilPart } from './repeat.ts';
import { instantOf, wallOf, weekday } from './time.ts';

const NY = 'America/New_York';
const iso = (day: string, time: string, zone = NY) =>
  new Date(instantOf(day, time, zone)).toISOString();
const days = (rrule: string | null, day: string, n = 5, from = day, time: string | null = null) => {
  const out: string[] = [];
  for (const d of daysFrom({ day, time, tz: NY, rrule }, from)) {
    out.push(d);
    if (out.length === n) break;
  }
  return out;
};

describe('time zones', () => {
  it('keeps the time on the clock when the clocks change', () => {
    expect(iso('2027-03-13', '09:00')).toBe('2027-03-13T14:00:00.000Z');
    expect(iso('2027-03-14', '09:00')).toBe('2027-03-14T13:00:00.000Z');
    expect(iso('2027-11-07', '09:00')).toBe('2027-11-07T14:00:00.000Z');
  });
  it('moves a time that is skipped, and takes the first of one that comes twice', () => {
    expect(iso('2027-03-14', '02:30')).toBe('2027-03-14T07:30:00.000Z'); // 3:30 EDT
    expect(iso('2027-11-07', '01:30')).toBe('2027-11-07T05:30:00.000Z'); // EDT
    expect(iso('2027-03-28', '02:30', 'Europe/Berlin')).toBe('2027-03-28T01:30:00.000Z');
    expect(iso('2026-06-01', '12:00', 'Asia/Kolkata')).toBe('2026-06-01T06:30:00.000Z');
  });
  it('reads the clock of a zone', () => {
    expect(wallOf(Date.parse('2026-12-23T04:30:00Z'), NY)).toEqual({
      day: '2026-12-22',
      time: '23:30',
    });
    expect(weekday('2026-12-23')).toBe(3);
  });
});

describe('repeats', () => {
  it('follows the rules calendars use', () => {
    expect(days(null, '2026-12-23')).toEqual(['2026-12-23']);
    expect(days('FREQ=DAILY;INTERVAL=2', '2026-12-30', 3)).toEqual([
      '2026-12-30',
      '2027-01-01',
      '2027-01-03',
    ]);
    expect(days('FREQ=WEEKLY;BYDAY=MO,TH', '2026-12-24', 4)).toEqual([
      '2026-12-24',
      '2026-12-28',
      '2026-12-31',
      '2027-01-04',
    ]);
    expect(days('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2026-12-25', 4)).toEqual([
      '2026-12-25',
      '2027-01-04',
      '2027-01-08',
      '2027-01-18',
    ]);
    // No 31st in February or April: those months are left out.
    expect(days('FREQ=MONTHLY', '2027-01-31', 3)).toEqual([
      '2027-01-31',
      '2027-03-31',
      '2027-05-31',
    ]);
    expect(days('FREQ=MONTHLY;BYDAY=2TU', '2026-12-08', 3)).toEqual([
      '2026-12-08',
      '2027-01-12',
      '2027-02-09',
    ]);
    expect(days('FREQ=MONTHLY;BYDAY=-1FR', '2026-12-25', 2)).toEqual(['2026-12-25', '2027-01-29']);
    expect(days('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-31', 2)).toEqual([
      '2027-01-31',
      '2027-02-28',
    ]);
    expect(days('FREQ=YEARLY', '2028-02-29', 2)).toEqual(['2028-02-29', '2032-02-29']);
  });
  it('ends by count or date, also when asked from the middle', () => {
    expect(days('FREQ=DAILY;COUNT=3', '2026-12-01', 9, '2026-12-03')).toEqual(['2026-12-03']);
    expect(days('FREQ=DAILY;UNTIL=20261203', '2026-12-01', 9)).toHaveLength(3);
    const until = untilPart('2026-12-03', '22:00', NY);
    expect(until).toBe('UNTIL=20261204T045900Z');
    expect(days(`FREQ=DAILY;${until}`, '2026-12-01', 9, '2026-12-01', '22:00')).toHaveLength(3);
  });
  it('finds a far day as fast as a near one, and the same days', () => {
    for (const rule of [
      'FREQ=DAILY;INTERVAL=3',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU',
      'FREQ=MONTHLY;INTERVAL=5',
      'FREQ=YEARLY',
    ]) {
      const all = days(rule, '2001-02-28', 9999).filter((d) => d >= '2026-12-23');
      expect(days(rule, '2001-02-28', 4, '2026-12-23')).toEqual(all.slice(0, 4));
    }
  });
  it('turns down what it does not know', () => {
    for (const r of ['FREQ=HOURLY', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2', 'X', 'FREQ=DAILY;COUNT=0'])
      expect(parseRule(r)).toBeNull();
    expect(parseRule('RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=MO')).not.toBeNull();
  });
  it('says it in words', () => {
    expect(describeRule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')).toBe('Every weekday');
    expect(describeRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH,MO')).toBe(
      'Every 2 weeks on Monday and Thursday',
    );
    expect(describeRule('FREQ=MONTHLY;BYDAY=-1FR')).toBe('Every month on the last Friday');
    expect(describeRule('FREQ=DAILY;COUNT=3')).toBe('Every day, 3 times');
  });
});

describe('quick add', () => {
  // Wednesday 23 December 2026, 14:10 in New York.
  const now = Date.parse('2026-12-23T19:10:20Z');
  const q = (text: string) => parseQuick(text, { now, zone: NY });
  it.each([
    ['Call the dentist tomorrow at 3pm', 'Call the dentist', '2026-12-24', '15:00'],
    ['remind me to take out the bins tonight', 'Take out the bins', '2026-12-23', '20:00'],
    ['Remind me in 20 minutes to check the oven', 'Check the oven', '2026-12-23', '14:31'],
    ['pay rent on the 1st', 'Pay rent', '2027-01-01', null],
    ['Pay rent on the 1st of every month', 'Pay rent', '2027-01-01', null],
    ['Renew the domain Jan 15', 'Renew the domain', '2027-01-15', null],
    ['Dinner at 7pm on Friday', 'Dinner', '2026-12-25', '19:00'],
    ['Swap the disk 12/28 at 9:30', 'Swap the disk', '2026-12-28', '09:30'],
    ['stretch at 9am', 'Stretch', '2026-12-24', '09:00'],
    ['Pick up the car next Wednesday', 'Pick up the car', '2026-12-30', null],
    ['Buy milk', 'Buy milk', null, null],
    ['Order 2 of the 8 TB drives', 'Order 2 of the 8 TB drives', null, null],
    ['Read about the sun', 'Read about the sun', null, null],
    ['Plan the May trip', 'Plan the May trip', null, null],
  ])('%s', (text, title, day, time) => {
    expect(q(text)).toMatchObject({ kind: 'task', title, day, time });
    expect(q(text).remind).toEqual(day ? [0] : []);
  });
  it('reads repeats', () => {
    expect(q('Water the plants every Monday and Thursday at 8am')).toMatchObject({
      title: 'Water the plants',
      day: '2026-12-24',
      time: '08:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,TH',
    });
    expect(q('Check backups every other week')).toMatchObject({
      title: 'Check backups',
      rrule: 'FREQ=WEEKLY;INTERVAL=2',
      day: '2026-12-23',
    });
    expect(q('Vitamins every morning')).toMatchObject({ rrule: 'FREQ=DAILY', time: '09:00' });
  });
  it('makes an event of something with an end, and a note of a note', () => {
    expect(q('Standup 10-10:30am tomorrow')).toMatchObject({
      kind: 'event',
      title: 'Standup',
      time: '10:00',
      minutes: 30,
    });
    expect(q('Lunch with Sam friday 11am-1pm')).toMatchObject({ time: '11:00', minutes: 120 });
    expect(q('note: the switch is on 10.0.0.2 since tomorrow')).toMatchObject({
      kind: 'note',
      title: 'the switch is on 10.0.0.2 since tomorrow',
      day: null,
    });
  });
  it('adds months without running over', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-11-30', 13)).toBe('2027-12-30');
  });
});

describe('requests to Google', () => {
  it('take turns when Colony wants fewer a second', async () => {
    let running = 0;
    let most = 0;
    let refused = 0;
    const sdk = {
      http: {
        fetch: async (url: string) => {
          if (refused < 2) {
            refused++;
            throw Object.assign(new Error('Too many requests'), { code: 'ERR_RATE_LIMIT' });
          }
          most = Math.max(most, ++running);
          await new Promise((r) => setTimeout(r, 1));
          running--;
          return { url };
        },
      },
    } as unknown as Sdk;
    const urls = Array.from({ length: 12 }, (_, i) => `https://www.googleapis.com/${i}`);
    const got = await Promise.all(urls.map((u) => paced(sdk, u)));
    expect(got).toEqual(urls.map((url) => ({ url })));
    expect(most).toBeLessThanOrEqual(3);
    const broken = { http: { fetch: () => Promise.reject(new Error('No route')) } };
    await expect(paced(broken as unknown as Sdk, 'x')).rejects.toThrow('No route');
  });
});

describe('things at the same time', () => {
  it('stand side by side', () => {
    const at = (start: number, end: number) => ({ start, end });
    expect(columns([at(0, 60), at(60, 120)])).toEqual([
      { col: 0, of: 1 },
      { col: 0, of: 1 },
    ]);
    expect(columns([at(0, 90), at(30, 60), at(60, 120), at(200, 230)])).toEqual([
      { col: 0, of: 2 },
      { col: 1, of: 2 },
      { col: 1, of: 2 },
      { col: 0, of: 1 },
    ]);
  });
});
