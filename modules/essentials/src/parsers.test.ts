import { describe, expect, it } from 'vitest';
import { parseFeed } from './feed.ts';
import { parseCalendar } from './ical.ts';

describe('feeds', () => {
  it('reads RSS 2.0 with CDATA, escaped HTML and relative links', () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Lab &amp; Co</title>
      <link>https://blog.example.com/</link>
      <item><title><![CDATA[First <b>post</b>]]></title><link>/posts/1</link>
        <pubDate>Tue, 10 Jun 2025 08:00:00 GMT</pubDate>
        <description>&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;</description></item>
      <item><title>Second</title><guid>https://blog.example.com/2</guid></item>
      <item><title>Bad link</title><link>javascript:alert(1)</link></item>
    </channel></rss>`;
    const f = parseFeed(xml, 'https://blog.example.com/feed.xml');
    expect(f.title).toBe('Lab & Co');
    expect(f.items).toEqual([
      {
        title: 'First post',
        link: 'https://blog.example.com/posts/1',
        date: '2025-06-10T08:00:00.000Z',
        summary: 'Hello & welcome',
      },
      { title: 'Second', link: 'https://blog.example.com/2', date: null, summary: null },
      { title: 'Bad link', link: null, date: null, summary: null },
    ]);
  });

  it('reads Atom with alternate links and caps the count', () => {
    const entries = Array.from(
      { length: 5 },
      (_, i) => `<entry><title type="html">Entry ${i}</title>
        <link rel="self" href="https://x.example/self/${i}"/><link rel="alternate" href="https://x.example/${i}"/>
        <updated>2025-01-0${i + 1}T00:00:00Z</updated><summary>S${i}</summary></entry>`,
    ).join('');
    const f = parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title>X</title><link href="https://x.example/"/>${entries}</feed>`,
      undefined,
      3,
    );
    expect(f.link).toBe('https://x.example/');
    expect(f.items).toHaveLength(3);
    expect(f.items[1]).toEqual({
      title: 'Entry 1',
      link: 'https://x.example/1',
      date: '2025-01-02T00:00:00.000Z',
      summary: 'S1',
    });
  });
});

const cal = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      // Lines starting with a space are folded continuations (RFC 5545 §3.1): keep them.
      ...e.trim().split('\n'),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');
const D = (s: string) => Date.parse(s);

describe('iCalendar', () => {
  it('reads UTC, zoned, all-day and folded events in the window, sorted', () => {
    const ics = cal(
      `UID:a\nDTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nSUMMARY:Stand-up\\, daily\nLOCATION:Room 1`,
      `UID:b\nDTSTART;TZID=Europe/Oslo:20260106T090000\nDURATION:PT30M\nSUMMARY:Dentist`,
      `UID:c\nDTSTART;VALUE=DATE:20260107\nDTEND;VALUE=DATE:20260108\nSUMMARY:Bins\n out`,
      `UID:d\nDTSTART:20251201T090000Z\nSUMMARY:Too early`,
      `UID:e\nDTSTART:20260105T080000Z\nSUMMARY:Cancelled\nSTATUS:CANCELLED`,
    );
    const ev = parseCalendar(ics, D('2026-01-05T00:00:00Z'), D('2026-01-12T00:00:00Z'));
    expect(ev).toEqual([
      {
        title: 'Stand-up, daily',
        location: 'Room 1',
        start: '2026-01-05T09:00:00.000Z',
        end: '2026-01-05T10:00:00.000Z',
        allDay: false,
      },
      // 09:00 in Oslo (UTC+1 in winter)
      {
        title: 'Dentist',
        location: null,
        start: '2026-01-06T08:00:00.000Z',
        end: '2026-01-06T08:30:00.000Z',
        allDay: false,
      },
      {
        title: 'Binsout',
        location: null,
        start: '2026-01-07T00:00:00.000Z',
        end: '2026-01-08T00:00:00.000Z',
        allDay: true,
      },
    ]);
  });

  it('stays fast with many long-running recurrences and with malformed lines', () => {
    const many = Array.from(
      { length: 300 },
      (_, i) =>
        `UID:w${i}\nDTSTART;TZID=Europe/Oslo:20100104T${String(8 + (i % 10)).padStart(2, '0')}0000\nDURATION:PT1H\nRRULE:FREQ=WEEKLY;BYDAY=MO,TH\nSUMMARY:Old ${i}`,
    );
    // Thousands of parameter-like parts and no value: nothing to read, and no long wait.
    const junk = `X-JUNK${';a="b"'.repeat(5000)}`;
    const t0 = performance.now();
    const ev = parseCalendar(
      cal(...many, junk),
      D('2026-01-05T00:00:00Z'),
      D('2026-01-12T00:00:00Z'),
      1000,
    );
    expect(performance.now() - t0).toBeLessThan(5000);
    // Monday the 5th and Thursday the 8th, for each of the 300.
    expect(ev).toHaveLength(600);
    expect(ev[0]).toMatchObject({ title: 'Old 0', start: '2026-01-05T07:00:00.000Z' });
  });

  it('expands weekly, monthly and yearly rules with EXDATE, COUNT and moved occurrences', () => {
    const ics = cal(
      // Every Mon and Wed at 18:00 Oslo time, from a year back; one cancelled, one moved.
      `UID:gym\nDTSTART;TZID=Europe/Oslo:20250106T180000\nDTEND;TZID=Europe/Oslo:20250106T190000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\nEXDATE;TZID=Europe/Oslo:20260107T180000\nSUMMARY:Gym`,
      `UID:gym\nRECURRENCE-ID;TZID=Europe/Oslo:20260112T180000\nDTSTART;TZID=Europe/Oslo:20260112T200000\nDTEND;TZID=Europe/Oslo:20260112T210000\nSUMMARY:Gym (late)`,
      // Second Tuesday of every month
      `UID:club\nDTSTART:20250909T170000Z\nRRULE:FREQ=MONTHLY;BYDAY=2TU\nSUMMARY:Book club`,
      // Birthday, all-day, yearly
      `UID:bday\nDTSTART;VALUE=DATE:19900113\nRRULE:FREQ=YEARLY\nSUMMARY:Birthday`,
      // Only three times, long ago
      `UID:short\nDTSTART:20240101T100000Z\nRRULE:FREQ=DAILY;COUNT=3\nSUMMARY:Over`,
      // Daily since 2010 (more occurrences than the cap) still reaches today
      `UID:pill\nDTSTART:20100101T070000Z\nRRULE:FREQ=DAILY\nSUMMARY:Pill`,
    );
    const ev = parseCalendar(ics, D('2026-01-05T00:00:00Z'), D('2026-01-14T00:00:00Z'), 200);
    const titles = ev
      .filter((e) => e.title !== 'Pill')
      .map((e) => `${e.start.slice(0, 16)} ${e.title}`);
    expect(titles).toEqual([
      '2026-01-05T17:00 Gym',
      // 2026-01-07 is excluded
      '2026-01-12T19:00 Gym (late)',
      '2026-01-13T00:00 Birthday',
      '2026-01-13T17:00 Book club',
    ]);
    expect(ev.filter((e) => e.title === 'Pill')).toHaveLength(9);
  });

  it('refuses things that are not calendars', () => {
    expect(() => parseCalendar('<html>', 0, 1)).toThrow('iCalendar');
  });
});
