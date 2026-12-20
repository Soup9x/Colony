import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  isSimplePattern,
  onPatternSwitchedOff,
  PATTERN_LIMITS,
  switchedOffPatterns,
  timedRegExp,
} from './schemaRegExp.js';

describe('patterns in module schemas', () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true, code: { regExp: timedRegExp } });

  it('validates like plain Ajv, on the direct and on the timed path', () => {
    const validate = ajv.compile({
      type: 'object',
      properties: {
        url: { type: 'string', pattern: '^https?://' },
        slug: { type: 'string', pattern: '^[a-z]+(-[a-z]+)*$' },
        day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      },
      patternProperties: { '^x-': { type: 'number' } },
    });
    expect(validate({ url: 'https://a.example', slug: 'two-words', day: '2026-01-31' })).toBe(true);
    expect(validate({ url: 'ftp://a.example' })).toBe(false);
    expect(validate({ slug: 'Two Words' })).toBe(false);
    expect(validate({ day: '31.01.2026' })).toBe(false);
    expect(validate({ 'x-count': 'three' })).toBe(false);
    expect(validate({ 'x-count': 3, url: `http://${'a'.repeat(2000)}` })).toBe(true);
  });

  it('keeps two patterns of one schema apart', () => {
    const validate = ajv.compile({
      type: 'object',
      properties: {
        a: { type: 'string', pattern: '^(a|b)+$' },
        c: { type: 'string', pattern: '^(c|d)+$' },
      },
    });
    expect(validate({ a: 'abba', c: 'cddc' })).toBe(true);
    expect(validate({ a: 'cddc' })).toBe(false);
    expect(validate({ c: 'abba' })).toBe(false);
  });

  it('stops a pattern that would stall the core, and switches it off when it keeps at it', () => {
    const seen: string[] = [];
    onPatternSwitchedOff((pattern) => seen.push(pattern));
    const validate = ajv.compile({ type: 'string', pattern: '^(a+)+$' });
    const evil = `${'a'.repeat(60)}!`; // takes longer than anyone will wait without the limit
    expect(validate('aaaa')).toBe(true);

    const started = performance.now();
    expect(validate(evil)).toBe(false);
    expect(performance.now() - started).toBeLessThan(5000);
    // Once is not enough to lose the pattern: values that fit still match.
    expect(switchedOffPatterns()).not.toContain('/^(a+)+$/u');
    expect(validate('aaaa')).toBe(true);

    for (let i = 0; i < 20 && seen.length === 0; i++) expect(validate(evil)).toBe(false);
    expect(seen).toEqual(['/^(a+)+$/u']);
    expect(switchedOffPatterns()).toContain('/^(a+)+$/u');

    // Switched off: nothing matches any more and no test runs, also for a newly compiled schema.
    const fresh = new Ajv2020({ code: { regExp: timedRegExp } }).compile({ pattern: '^(a+)+$' });
    const again = performance.now();
    for (let i = 0; i < 40; i++) expect(fresh(evil)).toBe(false);
    expect(performance.now() - again).toBeLessThan(40 * PATTERN_LIMITS.timeoutMs);
    expect(validate('aaaa')).toBe(false);
    onPatternSwitchedOff(() => {});
  });

  it('switches off a pattern that stays under the limit but keeps being slow', () => {
    const saved = { ...PATTERN_LIMITS };
    Object.assign(PATTERN_LIMITS, { timeoutMs: 2000, slowMs: 0, budgetMs: 5 });
    try {
      const re = timedRegExp('^(x|y)+z$', 'u');
      for (let i = 0; i < 5000 && !switchedOffPatterns().includes('/^(x|y)+z$/u'); i++)
        expect(re.test('xyxyxyxyz')).toBe(true);
      expect(switchedOffPatterns()).toContain('/^(x|y)+z$/u');
      expect(re.test('xyz')).toBe(false);
    } finally {
      Object.assign(PATTERN_LIMITS, saved);
    }
  });

  it('runs only patterns that cannot backtrack badly without the time limit', () => {
    expect(isSimplePattern('^https?://')).toBe(true);
    expect(isSimplePattern('^[a-z0-9-]+$')).toBe(true);
    expect(isSimplePattern('^\\d{4}-\\d{2}$')).toBe(true);
    expect(isSimplePattern('^\\(\\d{3}\\)$')).toBe(true);
    expect(isSimplePattern('^(a+)+$')).toBe(false);
    expect(isSimplePattern('^(a|a)*$')).toBe(false);
    expect(isSimplePattern('a*a*b')).toBe(false);
    expect(isSimplePattern('^https?://.*\\{q\\}')).toBe(false);
  });
});
