import vm from 'node:vm';

/**
 * The regular expressions in schemas that modules supply (`pattern`, `patternProperties` in
 * settings, event payloads, action parameters, widget options, ...) run in the core, on its
 * event loop. A careless or hostile pattern such as `^(a+)+$` can take minutes on a short
 * string, and nothing else in Colony would move meanwhile.
 *
 * `timedRegExp` is a regular expression engine for Ajv (`code: { regExp: timedRegExp }`) that
 * gives every test a time limit; a value whose test runs into it doesn't match. A pattern
 * that keeps being slow is switched off until Colony restarts: values then simply don't
 * match it, so they fail validation instead of stalling the core.
 */

export const PATTERN_LIMITS = {
  /** One test may take this long; then it is stopped and the value doesn't match. */
  timeoutMs: 50,
  /**
   * Tests slower than `slowMs` add up; over `budgetMs` within `windowMs` the pattern is
   * switched off. (A window, so that the odd slow test on a busy machine, over weeks of
   * running, never adds up to that.)
   */
  slowMs: 2,
  budgetMs: 250,
  windowMs: 60_000,
  /** Longer values always take the timed path. */
  directMaxLength: 256,
};

let report: (pattern: string, why: string) => void = () => {};

/** Where to say that a pattern was switched off (the module manager logs it). */
export function onPatternSwitchedOff(fn: (pattern: string, why: string) => void): void {
  report = fn;
}

const off = new Set<string>();
const spent = new Map<string, { ms: number; since: number }>();

/** Patterns switched off since start (`/pattern/flags`). */
export function switchedOffPatterns(): string[] {
  return [...off];
}

/**
 * Patterns that can't backtrack badly: no groups, and at most one repetition (`{3}` on a
 * single character doesn't count). On a short value they cost next to nothing and run as
 * they are; everything else pays for the time limit (about 0.1 ms a test).
 */
export function isSimplePattern(pattern: string): boolean {
  const p = pattern.replace(/\\./gs, 'x');
  if (p.includes('(')) return false;
  return (p.replace(/\{\d+\}/g, '').match(/[*+?{]/g)?.length ?? 0) <= 1;
}

// The time limit is the one `vm` gives a script: it also stops a regular expression that is
// in the middle of matching, which nothing else in Node can do on the same thread.
const sandbox = vm.createContext(Object.create(null) as { re?: RegExp; s?: string });
const runTest = new vm.Script('re.test(s)');

/** Count a slow test against the pattern's budget; over it the pattern is switched off. */
function slow(key: string, ms: number) {
  const now = Date.now();
  let w = spent.get(key);
  if (!w || now - w.since > PATTERN_LIMITS.windowMs) spent.set(key, (w = { ms: 0, since: now }));
  w.ms += ms;
  if (w.ms <= PATTERN_LIMITS.budgetMs) return;
  off.add(key);
  spent.delete(key);
  report(key, `its tests took ${Math.round(w.ms)} ms within a minute`);
}

function timedTest(re: RegExp, key: string, s: string): boolean {
  if (off.has(key)) return false;
  const started = performance.now();
  sandbox.re = re;
  sandbox.s = s;
  try {
    const matched = runTest.runInContext(sandbox, { timeout: PATTERN_LIMITS.timeoutMs }) === true;
    const ms = performance.now() - started;
    if (ms > PATTERN_LIMITS.slowMs) slow(key, ms);
    return matched;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
    slow(key, performance.now() - started);
    return false;
  } finally {
    sandbox.re = undefined;
    sandbox.s = undefined;
  }
}

/** Ajv's `code.regExp`: like `new RegExp(pattern, flags)`, with `test` under a time limit. */
export function timedRegExp(
  pattern: string,
  flags: string,
): { test(s: string): boolean; toString(): string } {
  const re = new RegExp(pattern, flags);
  const key = `/${pattern}/${flags}`;
  const direct = isSimplePattern(pattern);
  return {
    test: (s: string) =>
      direct && s.length <= PATTERN_LIMITS.directMaxLength ? re.test(s) : timedTest(re, key, s),
    // Ajv tells compiled patterns apart by this.
    toString: () => key,
  };
}
// Ajv only uses this name when it writes validators out as source code, which Colony doesn't.
timedRegExp.code = 'timedRegExp';
