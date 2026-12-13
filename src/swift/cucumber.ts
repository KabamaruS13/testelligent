/** CucumberSwift: its scenarios as tests, how to choose them and how to read its report. Plain TypeScript. */

import * as path from 'node:path';
import { featureGroup, featureReader, ScenarioLines, slashes } from '../bdd/features';
import type { ScanContext, ScanOutput } from '../languages/adapter';
import type { TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';

/** CucumberSwift's runner of a test target: `xctest` (the `CucumberSwift` product) or `testing` (`CucumberSwiftTesting`). */
export type CucumberRunner = 'xctest' | 'testing';

/** The runner a test target's dependencies name, if any. */
export function cucumberRunner(dependencies: string): CucumberRunner | undefined {
  if (/"CucumberSwiftTesting(Macros)?"/.test(dependencies)) return 'testing';
  if (/"CucumberSwift(Macros)?"/.test(dependencies)) return 'xctest';
  return undefined;
}

/** A feature as CucumberSwift names it: its path in the test bundle, under `Features/`. */
export function featureId(targetDir: string, file: string): string {
  const rel = slashes(path.relative(targetDir, file));
  return rel.startsWith('Features/') ? rel : `Features/${rel}`;
}

/** The same, from the path or `file:` URL of the copy in the built bundle that its report names. */
export function featureIdOfUri(uri: string): string {
  let p = uri.startsWith('file:') ? decodeURIComponent(uri.replace(/^file:\/\//, '')) : uri;
  const at = Math.max(p.lastIndexOf('.xctest/') + 8, p.lastIndexOf('.bundle/') + 8);
  if (at >= 8) p = p.slice(at);
  return p.startsWith('Contents/Resources/') ? p.slice('Contents/Resources/'.length) : p;
}

/** CucumberSwift counts a scenario from its first tag line, when tags are written above it; lines are one-based. */
export function scenarioStart(lines: readonly string[], keywordLine: number): number {
  let start = keywordLine;
  for (let i = keywordLine - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l.startsWith('@')) start = i;
    else if (l && !l.startsWith('#')) break;
  }
  return start + 1;
}

/** Every scenario of a target's feature files, with CucumberSwift's id as run id. */
export function scanCucumber(targetDir: string, files: readonly string[], context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const read = featureReader(context, out.notes);
  for (const file of files) {
    const f = read(file);
    if (!f) continue;
    const g = featureGroup(path.dirname(targetDir), file, f);
    if (!out.classes.some(c => c.className === g.location.className)) out.classes.push(g.location);
    const lines = context.read(file).split(/\r?\n/);
    const id = featureId(targetDir, file);
    const seen = new Map<string, number>();
    for (const s of f.scenarios) {
      const n = (seen.get(s.title) ?? 0) + 1;
      seen.set(s.title, n);
      out.tests.push(g.test(s, n > 1 ? `${s.title} #${n}` : s.title, `${id}:${scenarioStart(lines, s.line)}`));
    }
  }
  return out;
}

/** `CUCUMBER_SCENARIOS` for some scenarios: each scenario, or each example row of an outline. */
export function scenarioList(tests: readonly TestInfo[]): string {
  const ids: string[] = [];
  for (const t of tests) {
    if (!t.bdd || !t.runId) continue;
    const feature = t.runId.slice(0, t.runId.lastIndexOf(':'));
    if (t.bdd.examples.length) for (const e of t.bdd.examples) ids.push(`${feature}:${e.line + 1}`);
    else ids.push(t.runId);
  }
  return ids.map(i => i.replace(/%/g, '%25').replace(/,/g, '%2C')).join(',');
}

interface ReportStep { keyword?: string; name?: string; line?: number; result?: { status?: string; error_message?: string; duration?: number } }
interface ReportElement { type?: string; line?: number; name?: string; steps?: ReportStep[] }
interface ReportFeature { uri?: string; elements?: ReportElement[] }

/** Results from CucumberSwift's Cucumber JSON report, for the scenarios among `tests`. */
export function cucumberResults(report: unknown, tests: readonly TestInfo[]): TestResult[] {
  const lines = new ScenarioLines(tests);
  const files = new Map<string, string>();
  for (const t of tests) if (t.bdd && t.runId && t.file) files.set(t.runId.slice(0, t.runId.lastIndexOf(':')), t.file);
  const out: TestResult[] = [];
  for (const feature of Array.isArray(report) ? (report as ReportFeature[]) : []) {
    const id = featureIdOfUri(String(feature.uri ?? ''));
    for (const e of feature.elements ?? []) {
      if (e.type && e.type !== 'scenario') continue;
      const hit = lines.find(id, e.line ?? 0);
      if (!hit) continue;
      const steps = e.steps ?? [];
      const status = (s: ReportStep) => s.result?.status ?? 'skipped';
      const bad = steps.find(s => ['failed', 'undefined', 'ambiguous'].includes(status(s)));
      const outcome: Outcome = bad ? 'failed' : steps.length && steps.every(s => ['skipped', 'pending'].includes(status(s))) ? 'skipped' : 'passed';
      const step = bad && `${(bad.keyword ?? '').trim()} ${bad.name ?? ''}`.trim();
      const file = files.get(id);
      const message = bad && (status(bad) === 'undefined' ? `No step definition matches: ${step}` : status(bad) === 'ambiguous' ? `More than one step definition matches: ${step}` : [bad.result?.error_message?.replace(/ \(error\)$/, ''), `Step: ${step}`].filter(Boolean).join('\n'));
      const skippedBy = outcome === 'skipped' ? steps.map(s => s.result?.error_message).find(Boolean) : undefined;
      out.push({
        namespace: hit.test.namespace, classPath: hit.test.classPath, className: hit.test.className, method: hit.test.method, displayName: hit.name, outcome,
        durationMs: steps.reduce((sum, s) => sum + (s.result?.duration ?? 0), 0) / 1e6,
        message: message || skippedBy || undefined, stackTrace: bad && file && bad.line ? `at ${file}:${bad.line}` : undefined,
      });
    }
  }
  return out;
}
