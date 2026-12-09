/** Reading what `dotnet test` prints while it runs. */

import type { Outcome } from './trx';

export interface LiveResult {
  outcome: Outcome;
  /** The name as printed: a full name for xUnit, often just the method (and arguments) for NUnit and MSTest. */
  name: string;
  durationMs?: number;
}

const liveLine = /^\s{1,4}(Passed|Failed|Skipped)\s+(.+?)(?:\s+\[(<\s*)?([\d.,]+)\s*(ms|s|m)\])?\s*$/;

/** A per-test line from the console logger, such as `  Passed Ns.Class.Test [3 ms]`. */
export function parseLiveLine(line: string): LiveResult | undefined {
  const m = liveLine.exec(line);
  if (!m) return undefined;
  const [, word, name, lessThan, amount, unit] = m;
  if (/^(tests|test run)\b/i.test(name) || name.endsWith(':')) return undefined;
  const outcome: Outcome = word === 'Passed' ? 'passed' : word === 'Failed' ? 'failed' : 'skipped';
  let durationMs: number | undefined;
  if (amount !== undefined) {
    const n = Number(amount.replace(',', '.'));
    durationMs = lessThan ? 0 : unit === 's' ? n * 1000 : unit === 'm' ? n * 60_000 : n;
  }
  return { outcome, name, durationMs };
}

/** `Process Id: 1234, Name: testhost` – printed when VSTEST_HOST_DEBUG=1 and the test host waits for a debugger. */
export function parseDebugProcessId(line: string): number | undefined {
  const m = /Process Id:\s*(\d+)/i.exec(line);
  return m ? Number(m[1]) : undefined;
}

/** MSBuild errors: `path(12,5): error CS1002: ; expected [project]`. */
export function isBuildError(line: string): boolean {
  return /:\s*error\s+[A-Z]+\d+\s*:/.test(line) || /^\s*MSBUILD\s*:\s*error/i.test(line);
}

export interface StackLocation {
  file: string;
  /** One-based line number, as printed. */
  line: number;
}

/** File locations in a .NET stack trace: `at X.Y() in /path/File.cs:line 22`. */
export function stackLocations(stack: string): StackLocation[] {
  const found: StackLocation[] = [];
  for (const m of stack.matchAll(/\bin (.+?):line (\d+)/g)) found.push({ file: m[1].trim(), line: Number(m[2]) });
  return found;
}

/**
 * Splits a line of output into text and stack-frame links, so the panel can make `in File.cs:line 3` clickable.
 */
export function linkify(text: string): ({ text: string } | { text: string; file: string; line: number })[] {
  const parts: ({ text: string } | { text: string; file: string; line: number })[] = [];
  const re = /\bin (.+?):line (\d+)|((?:[A-Za-z]:)?[^\s():]*\.cs)\((\d+),\d+\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index!;
    if (start > last) parts.push({ text: text.slice(last, start) });
    if (m[1] !== undefined) {
      parts.push({ text: 'in ' });
      parts.push({ text: `${m[1]}:line ${m[2]}`, file: m[1].trim(), line: Number(m[2]) });
    } else {
      parts.push({ text: m[0], file: m[3], line: Number(m[4]) });
    }
    last = start + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
