/** Feature files as tests, for tools that run them directly or find them by line. Plain TypeScript. */

import * as path from 'node:path';
import type { ScanContext, ScanOutput } from '../languages/adapter';
import type { Checks } from '../languages/explain';
import { classNameOf, type SourceTest, type TestInfo } from '../model';
import { exampleResultName, parseFeature, type Feature, type Scenario } from './gherkin';

export const slashes = (p: string) => p.split(path.sep).join('/');

/** Reads each feature file once, and notes the ones it cannot use. */
export function featureReader(context: ScanContext, notes: string[]): (file: string) => Feature | undefined {
  const known = new Map<string, Feature | undefined>();
  return file => {
    if (known.has(file)) return known.get(file);
    let f: Feature | undefined;
    try { f = parseFeature(context.read(file)); } catch (e) { notes.push(`Could not read ${file}: ${(e as Error).message}`); }
    if (f?.language) { notes.push(`${file}: only English Gherkin keywords are read; "# language: ${f.language}" is skipped.`); f = undefined; }
    known.set(file, f);
    return f;
  };
}

/** Whether a feature file can be read at all. */
export function checkFeature(file: string, checks: Checks, read: (file: string) => string): boolean {
  let f: Feature | undefined;
  try { f = parseFeature(read(file)); } catch { return checks.no('The file cannot be read.'); }
  if (f?.language) return checks.no(`It is written in another language (# language: ${f.language}).`, 'Testelligent reads only English Gherkin keywords.');
  return f ? true : checks.no('It has no Feature: line.');
}

/** A feature as a class in the folder its file is in, and a way to make tests of its scenarios. */
export function featureGroup(projectDir: string, file: string, feature: Feature) {
  const folder = slashes(path.relative(projectDir, path.dirname(file)));
  const classPath = [feature.title || path.basename(file)];
  const className = classNameOf(folder, classPath);
  const test = (s: Scenario, method: string, runId: string): SourceTest => ({
    namespace: folder, classPath, className, method, file, line: s.line, column: s.column,
    categories: s.tags.filter(t => t.toLowerCase() !== 'ignore'), parameterized: s.outline, title: s.title,
    bdd: { header: s.header, examples: s.examples }, runId,
  });
  return { location: { className, file, line: feature.line, column: feature.column, title: feature.title }, test };
}

/** Every scenario of some feature files, with `file:line` as its run id. */
export function scanFeatures(projectDir: string, files: readonly string[], context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const read = featureReader(context, out.notes);
  for (const file of files) {
    const f = read(file);
    if (!f) continue;
    const g = featureGroup(projectDir, file, f);
    if (!out.classes.some(c => c.className === g.location.className)) out.classes.push(g.location);
    const seen = new Map<string, number>();
    for (const s of f.scenarios) {
      const n = (seen.get(s.title) ?? 0) + 1;
      seen.set(s.title, n);
      out.tests.push(g.test(s, n > 1 ? `${s.title} #${n}` : s.title, `${slashes(path.relative(projectDir, file))}:${s.line + 1}`));
    }
  }
  return out;
}

/** Finds the scenario or example row that starts at a one-based line of a feature file. */
export class ScenarioLines {
  private readonly lines = new Map<string, { test: TestInfo; name: string }>();

  constructor(tests: readonly TestInfo[]) {
    for (const t of tests) {
      if (!t.bdd || t.runId === undefined) continue;
      const file = t.runId.slice(0, t.runId.lastIndexOf(':'));
      this.lines.set(t.runId, { test: t, name: t.method });
      for (const e of t.bdd.examples) this.lines.set(`${file}:${e.line + 1}`, { test: t, name: exampleResultName(t.title ?? t.method, e) });
    }
  }

  /** The test, and the name its result should have. */
  find(file: string, line: number): { test: TestInfo; name: string } | undefined {
    return this.lines.get(`${file}:${line}`);
  }
}
