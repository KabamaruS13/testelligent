/** What every language reports back from a run. Plain TypeScript, no VS Code. */

export type Outcome = 'passed' | 'failed' | 'skipped';

export interface TestResult {
  /** Same form as TestInfo.className, see classNameOf in model.ts. */
  className: string;
  /** Method name, or the test's title in languages that name tests with text. */
  method: string;
  /** What the framework calls this result, with arguments for parameterized tests. */
  displayName: string;
  outcome: Outcome;
  durationMs: number;
  message?: string;
  stackTrace?: string;
  stdout?: string;
  stderr?: string;
  /** Set when className alone cannot be split back, e.g. when titles contain dots. */
  namespace?: string;
  classPath?: string[];
  /** Where the test is, when the framework says so. Zero-based line. */
  file?: string;
  line?: number;
}

/** A result seen while the run is still going. */
export interface LiveResult {
  outcome: Outcome;
  /** The name as printed, matched by guesswork; or the exact test. */
  name?: string;
  test?: { className: string; method: string };
  durationMs?: number;
}

/** A method name without arguments or generic suffix. */
export function methodOf(name: string): string {
  const cut = name.search(/[(<]/);
  return (cut < 0 ? name : name.slice(0, cut)).trim();
}
