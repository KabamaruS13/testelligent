/** Finds tests in Python source without running it. */

export interface PythonTest {
  classPath: string[];
  name: string;
  /** Zero-based. */
  line: number;
  column: number;
  marks: string[];
  parameterized: boolean;
}

export interface PythonClass { classPath: string[]; line: number; column: number; testCase: boolean }

export interface PythonScan {
  tests: PythonTest[];
  classes: PythonClass[];
  /** Calls of pytest-bdd's `scenarios(...)` and `@scenario(...)`. */
  bdd: { scenarios: string[][]; bound: { feature: string; title: string; test: string }[] };
  usesPytest: boolean;
}

/** A statement with its line breaks, comments and string contents taken out. */
interface Logical { indent: number; line: number; text: string; strings: string[] }

/** Splits source into logical lines. Strings become `"0"`, `"1"`… pointing into `strings`. */
export function logicalLines(source: string): Logical[] {
  const out: Logical[] = [];
  const text = source.replace(/^﻿/, '');
  let i = 0;
  let line = 0;
  let current: Logical | undefined;
  let depth = 0;
  let lineStart = true;
  let indent = 0;
  const end = () => { if (current && current.text.trim()) out.push({ ...current, text: current.text.trim() }); current = undefined; };
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') {
      line++; i++;
      if (depth > 0) { if (current) current.text += ' '; }
      else { end(); lineStart = true; indent = 0; }
      continue;
    }
    if (lineStart && (c === ' ' || c === '\t' || c === '\f')) { indent = c === '\t' ? indent - (indent % 8) + 8 : indent + 1; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\\' && /^\\\r?\n/.test(text.slice(i, i + 3))) { i += text[i + 1] === '\r' ? 3 : 2; line++; continue; }
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
    lineStart = false;
    current ??= { indent, line, text: '', strings: [] };
    if (c === '"' || c === '\'') {
      const prefix = /[a-zA-Z]{0,3}$/.exec(current.text)?.[0] ?? '';
      const raw = /^[rbuft]*r[rbuft]*$/i.test(prefix);
      if (/^(r|u|b|f|t|rb|br|rf|fr|rt|tr)$/i.test(prefix)) current.text = current.text.slice(0, -prefix.length);
      const quote = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length;
      let value = '';
      while (i < text.length && !text.startsWith(quote, i)) {
        if (text[i] === '\\') {
          if (text[i + 1] === '\n') line++;
          value += raw ? text.slice(i, i + 2) : text[i + 1] === 'n' ? '\n' : text[i + 1] === '\n' ? '' : text[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (text[i] === '\n') { if (quote.length === 1) break; line++; }
        value += text[i++];
      }
      if (text.startsWith(quote, i)) i += quote.length;
      current.text += `"${current.strings.length}"`;
      current.strings.push(value);
      continue;
    }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    current.text += c;
    i++;
  }
  end();
  return out;
}

/** pytest marks that say how to run a test rather than what kind it is. */
const technicalMarks = new Set(['parametrize', 'skip', 'skipif', 'xfail', 'usefixtures', 'filterwarnings', 'asyncio', 'anyio', 'django_db', 'timeout']);

function marksIn(text: string): { marks: string[]; parameterized: boolean } {
  const names = [...text.matchAll(/\bmark\.(\w+)/g)].map(m => m[1]);
  return { marks: names.filter(n => !technicalMarks.has(n)), parameterized: names.includes('parametrize') };
}

/**
 * Test functions and classes, by pytest's default rules: `test*` functions, in classes named `Test*`
 * or derived from unittest's TestCase. With `unittestOnly`, just the latter.
 */
export function scanPython(source: string, unittestOnly = false): PythonScan {
  const result: PythonScan = { tests: [], classes: [], bdd: { scenarios: [], bound: [] }, usesPytest: false };
  interface Scope { indent: number; kind: 'class' | 'other'; name?: string; collects?: boolean; marks: string[]; parameterized: boolean; testCase?: boolean }
  const stack: Scope[] = [];
  const cases = new Set<string>();
  const withInit = new Set<string>();
  let decorators: Logical[] = [];
  let module = { marks: [] as string[], parameterized: false };
  const lines = logicalLines(source);
  for (const l of lines) {
    while (stack.length && l.indent <= stack[stack.length - 1].indent) stack.pop();
    const t = l.text;
    if (/^(import|from)\s+(pytest|pytest_bdd)\b/.test(t)) result.usesPytest = true;
    if (t.startsWith('@')) { decorators.push(l); continue; }
    const mine = decorators;
    decorators = [];
    const outer = stack[stack.length - 1];
    // Code inside functions is never collected; `if` and `try` blocks are looked through.
    const inFunction = stack.some(s => s.kind === 'other');
    let m: RegExpExecArray | null;
    if ((m = /^class\s+(\w+)\s*(?:\[[^\]]*\])?\s*(?:\((.*)\))?\s*:/.exec(t))) {
      const bases = (m[2] ?? '').split(',').map(b => b.trim().split('.').pop()!);
      const testCase = bases.some(b => b.endsWith('TestCase') || cases.has(b));
      if (testCase) cases.add(m[1]);
      const own = marksIn(mine.map(d => d.text).join(' '));
      const parentOk = !inFunction && (!outer || outer.collects !== false);
      const collects = parentOk && (testCase ? !outer : !unittestOnly && m[1].startsWith('Test'));
      stack.push({ indent: l.indent, kind: inFunction ? 'other' : 'class', name: m[1], collects, testCase, ...own });
      if (collects) result.classes.push({ classPath: stack.map(s => s.name!), line: l.line, column: l.indent + t.indexOf(m[1], 5), testCase });
      continue;
    }
    if ((m = /^(?:async\s+)?def\s+(\w+)/.exec(t))) {
      const name = m[1];
      const classes = stack.filter(s => s.kind === 'class');
      const top = classes[classes.length - 1];
      if (!inFunction && top && !top.testCase && name === '__init__') withInit.add(classes.map(c => c.name).join('.'));
      const isTest = name.startsWith('test') && !inFunction && (top ? !!top.collects : !unittestOnly) && !mine.some(d => /^@(pytest\.)?fixture\b/.test(d.text));
      if (isTest) {
        const own = marksIn(mine.map(d => d.text).join(' '));
        const all = [module, ...classes, own];
        const test: PythonTest = {
          classPath: classes.map(c => c.name!), name, line: l.line, column: l.indent + t.indexOf(name, 3),
          marks: [...new Set(all.flatMap(x => x.marks))], parameterized: all.some(x => x.parameterized),
        };
        result.tests.push(test);
        if (!top) result.usesPytest = true;
        for (const d of mine) {
          const call = /^@(?:\w+\.)?scenario\(\s*(?:feature_name\s*=\s*)?"(\d+)"\s*,\s*(?:scenario_name\s*=\s*)?"(\d+)"/.exec(d.text);
          if (call) result.bdd.bound.push({ feature: d.strings[Number(call[1])], title: d.strings[Number(call[2])], test: name });
        }
      }
      stack.push({ indent: l.indent, kind: 'other', marks: [], parameterized: false });
      continue;
    }
    if (stack.length === 0 || stack.every(s => s.kind === 'class')) {
      if ((m = /^pytestmark\s*(?::[^=]*)?=(.*)$/.exec(t))) {
        const own = marksIn(m[1]);
        const target = outer ?? module;
        target.marks = [...target.marks, ...own.marks];
        target.parameterized ||= own.parameterized;
      } else if (!outer && (m = /^(?:\w+\.)?scenarios\((.*)\)$/.exec(t))) {
        const paths = [...m[1].matchAll(/(\w+\s*=\s*)?"(\d+)"/g)].filter(x => !x[1]).map(x => l.strings[Number(x[2])]);
        if (paths.length) result.bdd.scenarios.push(paths);
      }
    }
  }
  // pytest does not collect classes with a constructor (unittest's may have one).
  const dropped = (c: string[]) => c.some((_, i) => withInit.has(c.slice(0, i + 1).join('.')));
  result.tests = result.tests.filter(t => !dropped(t.classPath));
  result.classes = result.classes.filter(c => !dropped(c.classPath));
  return result;
}

/** pytest-bdd's rule for naming the test of a scenario bound with `scenarios()`. */
export function pytestBddName(title: string): string {
  return 'test_' + title.replace(/ /g, '_').replace(/[^\p{L}\p{N}_]/gu, '').replace(/^\p{Nd}+_*/u, '').toLowerCase();
}
