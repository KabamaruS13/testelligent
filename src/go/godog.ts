/** godog: its scenarios as tests, named as `go test` names the subtests godog starts for them. Plain TypeScript. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { exampleResultName, type ExampleRow, type Scenario } from '../bdd/gherkin';
import { featureGroup, featureReader } from '../bdd/features';
import type { ScanContext, ScanOutput } from '../languages/adapter';
import type { SourceTest } from '../model';

/** Go's isSpace in package testing: these become `_` in test names. */
function isSpace(code: number): boolean {
  if (code < 0x2000) return [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680].includes(code);
  return code <= 0x200a || [0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(code);
}

/** A subtest's name as Go writes it: spaces become underscores and unprintable characters are escaped. */
export function rewrite(name: string): string {
  let out = '';
  for (const ch of name) {
    const code = ch.codePointAt(0)!;
    if (isSpace(code)) out += '_';
    else if (/\p{C}/u.test(ch)) {
      const short: Record<number, string> = { 7: '\\a', 8: '\\b' };
      out += short[code] ?? (code < 0x80 ? `\\x${code.toString(16).padStart(2, '0')}` : code <= 0xffff ? `\\u${code.toString(16).padStart(4, '0')}` : `\\U${code.toString(16).padStart(8, '0')}`);
    } else out += ch;
  }
  return out;
}

/** Go makes names of subtests of one parent unique in the order they start, adding `#01`, `#02`. */
export class SubtestNames {
  private readonly seen = new Map<string, number>();

  unique(name: string): string {
    let n = rewrite(name);
    let empty = n === '';
    for (;;) {
      const next = this.seen.get(n);
      if (!empty && next === undefined) { this.seen.set(n, 1); return n; }
      this.seen.set(n, (next ?? 0) + 1);
      n = `${n}#${String(next ?? 0).padStart(2, '0')}`;
      empty = false;
    }
  }
}

/** godog's feature files for its paths, in the order it reads them: each path in turn, folders walked in name order. */
export function godogFeatureFiles(packageDir: string, paths: readonly string[]): string[] {
  const out: string[] = [];
  const add = (f: string) => { if (!out.includes(f)) out.push(f); };
  const walk = (dir: string) => {
    let names: string[];
    try { names = fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); } catch { return; }
    for (const n of names) {
      const full = path.join(dir, n);
      let stat: fs.Stats;
      try { stat = fs.statSync(full); } catch { continue; }
      if (stat.isDirectory()) walk(full);
      else if (n.endsWith('.feature')) add(full);
    }
  };
  for (const p of paths) {
    const full = path.resolve(packageDir, p.replace(/:\d+$/, ''));
    let stat: fs.Stats;
    try { stat = fs.statSync(full); } catch { continue; }
    if (stat.isDirectory()) walk(full);
    else add(full);
  }
  return out;
}

/** A scenario's name for one example row: its placeholders filled in, as in Gherkin's pickles. */
export function pickleName(s: Pick<Scenario, 'title' | 'header'>, row?: ExampleRow): string {
  if (!row) return s.title;
  return s.title.replace(/<([^<>]*)>/g, (all, name: string) => {
    const i = s.header.indexOf(name);
    return i < 0 ? all : row.values[i] ?? '';
  });
}

/** godog's tag filter: `,` between alternatives, `&&` within one, `~` for not. */
export function tagsMatch(filter: string | undefined, tags: readonly string[]): boolean {
  if (!filter) return true;
  const has = (t: string) => tags.some(x => x.replace(/@/g, '') === t);
  return filter.split(',').some(alt => alt.length > 0 && alt.split('&&').every(part => {
    const t = part.trim().replace(/@/g, '');
    return t.startsWith('~') ? !has(t.slice(1)) : has(t);
  }));
}

/** Where to find one scenario's results: its package, the test that runs godog, and the subtest of each pickle. */
export interface GoRunId { pkg: string; test: string; subs?: string[] }

export const goRunId = (id: GoRunId) => JSON.stringify(id);
export const parseGoRunId = (runId: string | undefined): GoRunId | undefined => {
  if (!runId) return undefined;
  try { return JSON.parse(runId) as GoRunId; } catch { return undefined; }
};

/** The scenarios one godog test runs, each with the subtest names of its pickles. */
export function scanGodog(moduleDir: string, pkg: string, packageDir: string, runner: { test: string; paths: string[]; tags?: string }, context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const read = featureReader(context, out.notes);
  const names = new SubtestNames();
  for (const file of godogFeatureFiles(packageDir, runner.paths)) {
    const f = read(file);
    if (!f) continue;
    const g = featureGroup(moduleDir, file, f);
    if (!out.classes.some(c => c.className === g.location.className)) out.classes.push(g.location);
    const seen = new Map<string, number>();
    for (const s of f.scenarios) {
      const rows = s.outline ? s.examples.filter(e => tagsMatch(runner.tags, [...s.tags, ...e.tags])) : [];
      if (s.outline ? !rows.length : !tagsMatch(runner.tags, s.tags)) continue;
      const subs = s.outline ? rows.map(r => names.unique(pickleName(s, r))) : [names.unique(s.title)];
      const n = (seen.get(s.title) ?? 0) + 1;
      seen.set(s.title, n);
      const t: SourceTest = g.test(s, n > 1 ? `${s.title} #${n}` : s.title, goRunId({ pkg, test: runner.test, subs }));
      if (s.outline) t.bdd = { header: s.header, examples: rows };
      out.tests.push(t);
    }
  }
  return out;
}

/** The result name of an outline's pickle, which caseLabel maps back to its example row. */
export function godogCaseName(t: { title?: string; method: string; bdd?: { examples: ExampleRow[] } }, index: number): string {
  const row = t.bdd?.examples[index];
  return row ? exampleResultName(t.title ?? t.method, row) : t.method;
}
