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

  it('reads hostile input in linear time', () => {
    const n = 200_000;
    const hostile = [
      // Opening tags that never close, of every kind the parser looks for.
      '<rss><channel>' + '<item>'.repeat(n),
      '<rss><channel>' + '<title>'.repeat(n) + '<link '.repeat(n),
      '<feed>' + '<entry>'.repeat(n),
      '<feed>' + '<link '.repeat(n) + '<link href="'.repeat(n),
      // Inside an item's text: unclosed CDATA, scripts, tags, entities and quotes.
      ...[
        '<![CDATA['.repeat(n),
        '<script>'.repeat(n),
        '&lt;script&gt;'.repeat(n),
        '<style <script '.repeat(n),
        '<'.repeat(n * 4),
        '<br' + ' '.repeat(n * 4),
        '&'.repeat(n) + '&#x' + 'a'.repeat(n) + '&' + 'a'.repeat(n),
      ].map(
        (junk) =>
          `<rss><channel><item><title>${junk}</title><description>${junk}</description></item></channel></rss>`,
      ),
      `<feed><entry><link ${'rel="'.repeat(n)}><link ${"href='".repeat(n)}></entry></feed>`,
    ];
    const t0 = performance.now();
    for (const xml of hostile) expect(() => parseFeed(xml, 'https://x.example/')).not.toThrow();
    // Quadratic scans took minutes on these; linear ones take milliseconds.
    expect(performance.now() - t0).toBeLessThan(3000);
    // And the scans still read a normal item after junk.
    const f = parseFeed(
      `<rss><channel><title>T</title>${'<item>'.repeat(1000)}<title>A <b>b</b><script>x</script> &amp; c</title><link>/1</link></item></channel></rss>`,
      'https://x.example/',
    );
    expect(f.items).toEqual([
      { title: 'A b & c', link: 'https://x.example/1', date: null, summary: null },
    ]);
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

  /** `YYYY-MM-DDTHH:MM` starts of what `rule` gives in January 2026 (or the given window). */
  const starts = (event: string, from = '2026-01-01T00:00:00Z', to = '2026-02-01T00:00:00Z') =>
    parseCalendar(cal(event), D(from), D(to), 500).map((e) => e.start.slice(0, 16));
  const days = (rule: string, dtstart = '20250103T100000Z', from?: string, to?: string) =>
    starts(`UID:x\nDTSTART:${dtstart}\nRRULE:${rule}\nSUMMARY:X`, from, to).map((t) =>
      t.slice(5, 10),
    );

  it('expands "last Friday", positions, month days and months', () => {
    // Last Friday of the month: not every Friday.
    expect(days('FREQ=MONTHLY;BYDAY=-1FR')).toEqual(['01-30']);
    expect(days('FREQ=MONTHLY;BYDAY=1MO,3MO')).toEqual(['01-05', '01-19']);
    // Last working day of the month.
    expect(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')).toEqual(['01-30']);
    expect(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,2')).toEqual(['01-01', '01-02']);
    expect(days('FREQ=MONTHLY;BYMONTHDAY=15,-1')).toEqual(['01-15', '01-31']);
    // Friday the 13th.
    expect(
      days(
        'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13',
        undefined,
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
      ),
    ).toEqual(['02-13', '03-13', '11-13']);
    // The 31st only in months that have one.
    expect(
      days('FREQ=MONTHLY', '20250131T100000Z', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z'),
    ).toEqual(['01-31', '03-31', '05-31']);
    // Working days.
    expect(
      days(
        'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR',
        undefined,
        '2026-01-05T00:00:00Z',
        '2026-01-13T00:00:00Z',
      ),
    ).toEqual(['01-05', '01-06', '01-07', '01-08', '01-09', '01-12']);
    // Only in the months named (and a summer-only rule ends the walk in winter).
    expect(days('FREQ=WEEKLY;BYMONTH=6')).toEqual([]);
    expect(days('FREQ=DAILY;BYMONTH=1;BYMONTHDAY=1,2')).toEqual(['01-01', '01-02']);
    expect(days('FREQ=MONTHLY;BYMONTH=1,7;BYMONTHDAY=4')).toEqual(['01-04']);
  });

  it('expands yearly rules by weekday and month', () => {
    const y2026 = ['2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'] as const;
    // Thanksgiving: the fourth Thursday of November.
    expect(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '20201126T100000Z', ...y2026)).toEqual([
      '11-26',
    ]);
    // Clocks change: last Sunday of March and of October.
    expect(days('FREQ=YEARLY;BYMONTH=3,10;BYDAY=-1SU', '20200329T100000Z', ...y2026)).toEqual([
      '03-29',
      '10-25',
    ]);
    expect(days('FREQ=YEARLY;BYMONTH=2,8', '20200210T100000Z', ...y2026)).toEqual([
      '02-10',
      '08-10',
    ]);
    // The 20th Monday of the year.
    expect(days('FREQ=YEARLY;BYDAY=20MO', '20200518T100000Z', ...y2026)).toEqual(['05-18']);
    // Every other year; Feb 29 only in leap years.
    expect(days('FREQ=YEARLY;INTERVAL=2', '20250610T100000Z', ...y2026)).toEqual([]);
    expect(
      days('FREQ=YEARLY', '20240229T100000Z', '2025-01-01T00:00:00Z', '2029-01-01T00:00:00Z'),
    ).toEqual(['02-29']);
  });

  it('honours INTERVAL with WKST, UNTIL and COUNT', () => {
    const jan5 = '20260105T100000Z'; // a Monday
    // Weeks start on Monday unless the rule says otherwise.
    expect(days('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO', jan5)).toEqual([
      '01-05',
      '01-11',
      '01-19',
      '01-25',
    ]);
    expect(days('FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,MO', jan5)).toEqual([
      '01-05',
      '01-18',
      '01-19',
    ]);
    // A date as UNTIL includes that day.
    expect(days('FREQ=DAILY;UNTIL=20260107', jan5)).toEqual(['01-05', '01-06', '01-07']);
    expect(days('FREQ=DAILY;UNTIL=20260107T095959Z', jan5)).toEqual(['01-05', '01-06']);
    expect(days('FREQ=DAILY;INTERVAL=3;COUNT=3', jan5)).toEqual(['01-05', '01-08', '01-11']);
    expect(days('FREQ=MONTHLY;BYDAY=-1FR;COUNT=2', '20251128T100000Z')).toEqual([]);
  });

  it('shows only the first occurrence of rules it cannot expand', () => {
    const jan5 = '20260105T100000Z';
    for (const rule of [
      'FREQ=HOURLY',
      'FREQ=YEARLY;BYWEEKNO=2;BYDAY=MO',
      'FREQ=YEARLY;BYYEARDAY=5,100',
      'FREQ=DAILY;BYHOUR=9,17',
      'FREQ=DAILY;BYSETPOS=1',
      'FREQ=WEEKLY;BYDAY=2MO',
      'FREQ=WEEKLY;BYDAY=XX',
      'FREQ=DAILY;INTERVAL=0',
      'FREQ=DAILY;UNTIL=soon',
      'FREQ=DAILY;BYFUTURE=1',
      'BYDAY=MO',
    ])
      expect(days(rule, jan5), rule).toEqual(['01-05']);
  });

  it('reads floating times and Windows zone names in the right zone', () => {
    const at = (dtstart: string, zone?: string) =>
      parseCalendar(
        cal(`UID:z\n${dtstart}\nSUMMARY:Z`),
        D('2026-01-05T00:00:00Z'),
        D('2026-01-12T00:00:00Z'),
        { zone },
      ).map((e) => e.start.slice(0, 16));
    // No zone and no Z: wall-clock time in the zone given (UTC without one).
    expect(at('DTSTART:20260106T090000', 'America/New_York')).toEqual(['2026-01-06T14:00']);
    expect(at('DTSTART:20260106T090000')).toEqual(['2026-01-06T09:00']);
    expect(at('DTSTART:20260106T090000', 'Not/AZone')).toEqual(['2026-01-06T09:00']);
    // UTC and zoned times don't move.
    expect(at('DTSTART:20260106T090000Z', 'America/New_York')).toEqual(['2026-01-06T09:00']);
    expect(at('DTSTART;TZID=Europe/Oslo:20260106T090000', 'America/New_York')).toEqual([
      '2026-01-06T08:00',
    ]);
    // Outlook's Windows names.
    expect(at('DTSTART;TZID=Eastern Standard Time:20260106T090000')).toEqual(['2026-01-06T14:00']);
    expect(at('DTSTART;TZID="India Standard Time":20260106T090000')).toEqual(['2026-01-06T03:30']);
    expect(at('DTSTART;TZID=W. Europe Standard Time:20260106T090000')).toEqual([
      '2026-01-06T08:00',
    ]);
    expect(at('DTSTART;TZID=FLE Standard Time:20260106T090000')).toEqual(['2026-01-06T07:00']);
    expect(at('DTSTART;TZID=Greenland Standard Time:20260106T090000')).toHaveLength(1);
    // A zone that can't be placed is read like a floating time.
    expect(at('DTSTART;TZID=Customized Time Zone:20260106T090000', 'Asia/Tokyo')).toEqual([
      '2026-01-06T00:00',
    ]);
    // A floating repeat keeps its wall-clock time across the change to summer time.
    expect(
      parseCalendar(
        cal(`UID:f\nDTSTART:20260302T090000\nRRULE:FREQ=WEEKLY\nSUMMARY:F`),
        D('2026-03-01T00:00:00Z'),
        D('2026-03-15T00:00:00Z'),
        { zone: 'America/New_York' },
      ).map((e) => e.start.slice(0, 16)),
    ).toEqual(['2026-03-02T14:00', '2026-03-09T13:00']);
  });

  it('refuses things that are not calendars', () => {
    expect(() => parseCalendar('<html>', 0, 1)).toThrow('iCalendar');
  });
});
