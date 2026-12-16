import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkFeature } from '../bdd/features';
import type { ExplainContext, LanguageAdapter, RunContext, ScanContext, ScanOutput, Settings, SourceProject } from '../languages/adapter';
import { argumentRules, byDefault, config, listed, relativeTo, type Checks, type Rule } from '../languages/explain';
import { listFiles } from '../languages/files';
import { ReportTail, runProcess } from '../languages/process';
import { classNameOf, type TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';
import { cucumberResults, cucumberRunner, scanCucumber, scenarioList, type CucumberRunner } from './cucumber';
import { scanSwift, settleXCTest } from './scan';

export interface SwiftProject extends SourceProject {
  /** Test targets and their folders. */
  targets: { name: string; dir: string; cucumber?: CucumberRunner }[];
}

export const skippedDirs = new Set(['.build', '.swiftpm', 'build', 'DerivedData', 'Pods', 'Carthage', 'node_modules']);
const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

/** Finds Swift packages with test targets. */
export function findSwiftProjects(root: string, settings: Settings = (_, fallback) => fallback): { projects: SwiftProject[]; projectDirs: string[] } {
  const manifests = listFiles(root, n => n === 'Package.swift', { skip: skippedDirs });
  const projectDirs = manifests.map(m => path.dirname(m));
  const projects: SwiftProject[] = [];
  for (const manifest of manifests) {
    const dir = path.dirname(manifest);
    const text = read(manifest).replace(/\/\/.*$/gm, '');
    const targets = new Map<string, { dir: string; cucumber?: CucumberRunner }>();
    for (const m of text.matchAll(/\.testTarget\s*\(\s*name\s*:\s*"([^"]+)"/g)) {
      const args = callArguments(text, m.index + m[0].length);
      const custom = /\bpath\s*:\s*"([^"]+)"/.exec(args.replace(/\[[^\]]*\]/g, ''))?.[1];
      targets.set(m[1], { dir: path.join(dir, custom ?? path.join('Tests', m[1])), cucumber: cucumberRunner(args) });
    }
    // Manifests built in code: every folder under Tests is a target.
    if (!targets.size) for (const e of (() => { try { return fs.readdirSync(path.join(dir, 'Tests'), { withFileTypes: true }); } catch { return []; } })()) if (e.isDirectory()) targets.set(e.name, { dir: path.join(dir, 'Tests', e.name) });
    const list = [...targets].map(([name, t]) => ({ name, ...t })).filter(t => fs.existsSync(t.dir));
    if (!list.length) continue;
    const name = /\bPackage\s*\(\s*name\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? path.basename(dir);
    const rules: Rule[] = [
      { name: 'Test targets', values: list.map(t => t.name), source: targets.size && /\.testTarget/.test(text) ? config(manifest) : { kind: 'default', label: 'folders in Tests' } },
      { name: 'Test files', values: list.map(t => `${relativeTo(dir, t.dir)}/**/*.swift`), source: byDefault('Swift') },
      ...(list.some(t => t.cucumber) ? [{ name: 'Gherkin', values: list.filter(t => t.cucumber).map(t => `${t.name}: CucumberSwift`), source: config(manifest) }] : []),
      ...argumentRules(settings, 'swift.testArguments'),
    ];
    projects.push({ path: `${dir}#swift`, name, dir, file: manifest, framework: 'Swift', targets: list, rules });
  }
  return { projects, projectDirs };
}

/** The rest of a call, from just after its opening parenthesis to the one that closes it. */
function callArguments(text: string, from: number): string {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { i = text.indexOf('"', i + 1); if (i < 0) break; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return text.slice(from, i);
  }
  return text.slice(from);
}

/** Swift Testing names tests by their signature, `adds()`; XCTest by the method name. Scenarios are neither. */
const isSwiftTesting = (t: Pick<TestInfo, 'method' | 'bdd'>) => !t.bdd && t.method.endsWith(')');

export function scanSwiftProject(p: SwiftProject, context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const frameworks = new Set<string>();
  for (const target of p.targets) {
    const files = listFiles(target.dir, n => n.endsWith('.swift'), { skip: skippedDirs, nested: context.projectDirs });
    const scans = files.map(file => {
      try { return { file, scan: scanSwift(context.read(file)) }; } catch (e) { out.notes.push(`Could not read ${file}: ${(e as Error).message}`); return undefined; }
    }).filter((x): x is NonNullable<typeof x> => !!x);
    const inherited = settleXCTest(scans.map(s => s.scan));
    scans.forEach(({ file, scan }, n) => {
      for (const t of scan.types) out.classes.push({ className: classNameOf(target.name, t.types), file, line: t.line, column: t.column, title: t.title });
      for (const t of [...scan.tests, ...inherited[n]]) {
        frameworks.add(t.framework === 'xctest' ? 'XCTest' : 'Swift Testing');
        out.tests.push({
          namespace: target.name, classPath: t.types, className: classNameOf(target.name, t.types), method: t.name, file, line: t.line, column: t.column,
          categories: t.tags, parameterized: t.parameterized, ...(t.title ? { title: t.title } : {}),
        });
      }
    });
    if (target.cucumber) {
      const features = listFiles(target.dir, n => n.endsWith('.feature'), { skip: skippedDirs, nested: context.projectDirs });
      const bdd = scanCucumber(target.dir, features, context);
      out.tests.push(...bdd.tests);
      out.classes.push(...bdd.classes);
      out.notes.push(...bdd.notes);
      if (bdd.tests.length) frameworks.add('CucumberSwift');
    }
  }
  p.framework = [...frameworks].sort().join(', ') || 'Swift';
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `--filter` patterns for the chosen tests; none when everything is chosen. */
export function swiftFilters(tests: readonly TestInfo[], wholeClasses: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const t of tests) {
    if (t.bdd) continue;
    const types = t.classPath.join(isSwiftTesting(t) ? '/' : '.');
    const owner = `^${escape(t.namespace)}\\.${types ? escape(types) + '/' : ''}`;
    if (wholeClasses.has(t.className) && types) out.add(owner);
    else out.add(owner + escape(t.method) + (isSwiftTesting(t) ? '' : '$'));
  }
  return [...out];
}

interface Running { started: number; issues: { message: string; stack: string; testCase?: string }[]; cases: Map<string, { started: number; failed: boolean }>; caseResults: TestResult[] }

/** Turns XCTest's console lines and Swift Testing's events into results. */
export class SwiftResults {
  readonly results: TestResult[] = [];
  private readonly byId = new Map<string, TestInfo>();
  private readonly running = new Map<string, Running>();
  private xctest: { key: string; target: string; types: string[]; method: string; out: string[]; issues: string[]; skip?: string } | undefined;

  /** With `chosenOnly`, results of other tests are left out: for runs that cannot choose tests by name. */
  constructor(tests: readonly TestInfo[], private readonly onResult: (r: TestResult) => void, private readonly chosenOnly = false) {
    for (const t of tests) this.byId.set(JSON.stringify([t.namespace, ...t.classPath, t.method]), t);
  }

  private emit(target: string, types: string[], method: string, r: Omit<TestResult, 'className' | 'method' | 'namespace' | 'classPath'>): void {
    const known = this.byId.get(JSON.stringify([target, ...types, method]));
    if (!known && this.chosenOnly && !(r.outcome === 'failed' && (target === 'CucumberSwift' || types[0] === 'CucumberFeatures'))) return;
    const result: TestResult = { ...r, namespace: target, classPath: known?.classPath ?? types, className: known?.className ?? classNameOf(target, types), method };
    this.results.push(result);
    this.onResult(result);
  }

  /** A result read elsewhere, such as from CucumberSwift's report. */
  add(r: TestResult): void {
    this.results.push(r);
    this.onResult(r);
  }

  /** XCTest prints `Test Case '-[Target.Class testX]' started.` on macOS, and `Test Case 'Class.testX' started at …` elsewhere. */
  line(l: string): void {
    const m = /^Test Case '(?:-\[(\w+)\.([\w.]+) (\w+)\]|([\w.]+)\.(\w+))' (started|passed|failed|skipped)(?: \((\d+(?:\.\d+)?) seconds\))?/.exec(l);
    if (m) {
      const target = m[1] ?? '';
      const type = m[2] ?? m[4];
      const method = m[3] ?? m[5];
      const [what, seconds] = [m[6], m[7]];
      const key = `${target}.${type}/${method}`;
      if (what === 'started') { this.xctest = { key, target, types: type.split('.').slice(target ? 0 : -1), method, out: [], issues: [] }; return; }
      const t = this.xctest?.key === key ? this.xctest : { key, target, types: type.split('.'), method, out: [], issues: [] as string[] };
      this.xctest = undefined;
      const outcome: Outcome = what === 'passed' ? 'passed' : what === 'failed' ? 'failed' : 'skipped';
      // CucumberSwift checks the feature files in a test of its own: worth showing only when it fails.
      if (t.target === 'CucumberSwift' && outcome !== 'failed') return;
      const message = outcome === 'skipped' ? ('skip' in t ? t.skip : undefined) : t.issues.map(i => i.replace(/^.*?: (error: )?-?\[?[\w. ]+\]? : /, '')).join('\n');
      this.emit(t.target || this.firstTarget(t.types[0]), t.types, t.method, {
        displayName: t.method, outcome, durationMs: Number(seconds ?? 0) * 1000, message: message || undefined,
        stackTrace: t.issues.map(i => /^(.+?\.swift:\d+):/.exec(i)?.[1]).filter(Boolean).map(f => `at ${f}`).join('\n') || undefined, stdout: t.out.join('\n') || undefined,
      });
      return;
    }
    if (!this.xctest) return;
    if (/:\d+: error: /.test(l)) this.xctest.issues.push(l);
    else if (/ : Test skipped - (.*)$/.test(l)) Object.assign(this.xctest, { skip: / : Test skipped - (.*)$/.exec(l)![1] });
    else this.xctest.out.push(l);
  }

  private firstTarget(type: string): string {
    for (const k of this.byId.keys()) { const [target, first] = JSON.parse(k) as string[]; if (first === type) return target; }
    return '';
  }

  /** One message of Swift Testing's event stream. */
  event(e: any): void {
    if (e?.kind !== 'event') return;
    const p = e.payload;
    const id: string | undefined = p.testID;
    if (!id) return;
    // CucumberSwift's scenarios are read from its report; its check of the feature files counts only when it fails.
    if (/^[^/]+\.CucumberFeatures\//.test(id) && !(/\/gherkin\(\)/.test(id) && ['testStarted', 'issueRecorded', 'testEnded'].includes(p.kind))) return;
    const at = Number(p.instant?.since1970 ?? 0) * 1000;
    const text = (p.messages ?? []).map((m: any) => m.text).join('\n');
    switch (p.kind) {
      case 'testStarted': this.running.set(id, { started: at, issues: [], cases: new Map(), caseResults: [] }); break;
      case 'testCaseStarted': this.running.get(id)?.cases.set(p._testCase?.displayName ?? '', { started: at, failed: false }); break;
      case 'issueRecorded': {
        const run = this.running.get(id);
        if (!run || p.issue?.isKnown) break;
        const where = p._sourceLocation ?? p.issue?.sourceLocation;
        const file = where?._filePath ?? where?.filePath;
        run.issues.push({ message: text, stack: file ? `at ${file}:${where.line}:${where.column}` : '', testCase: p._testCase?.displayName });
        const c = p._testCase && run.cases.get(p._testCase.displayName);
        if (c) c.failed = true;
        break;
      }
      case 'testCaseEnded': {
        const run = this.running.get(id);
        const name = p._testCase?.displayName ?? '';
        const c = run?.cases.get(name);
        if (!run || !c) break;
        const issues = run.issues.filter(i => i.testCase === name);
        const { target, types, method } = parseId(id);
        // Parameterized results are named by their arguments, so they read well beside the test's name.
        this.emit(target, types, method, { displayName: `(${name})`, outcome: c.failed ? 'failed' : 'passed', durationMs: at - c.started, ...this.issues(issues) });
        run.caseResults.push(this.results[this.results.length - 1]);
        break;
      }
      case 'testSkipped': {
        const { target, types, method } = parseId(id);
        this.emit(target, types, method, { displayName: method, outcome: 'skipped', durationMs: 0, message: (p._comments ?? []).join('\n') || text.replace(/^.*skipped: /, '').replace(/^"|"$/g, '') || undefined });
        break;
      }
      case 'testEnded': {
        const run = this.running.get(id);
        this.running.delete(id);
        const { target, types, method } = parseId(id);
        if (!run || !method.endsWith(')') || run.caseResults.length) break; // suites, and tests reported case by case
        if (types[0] === 'CucumberFeatures' && !run.issues.length) break;
        this.emit(target, types, method, { displayName: method, outcome: run.issues.length ? 'failed' : 'passed', durationMs: at - run.started, ...this.issues(run.issues) });
        break;
      }
    }
  }

  private issues(list: Running['issues']) {
    return list.length ? { message: list.map(i => i.message).join('\n\n'), stackTrace: list.map(i => i.stack).filter(Boolean).join('\n') || undefined } : {};
  }
}

/** `Target.Suite/Nested/works()/File.swift:33:10` into its parts. */
export function parseId(id: string): { target: string; types: string[]; method: string } {
  const parts = id.split('/');
  if (/\.swift:\d+:\d+$/.test(parts[parts.length - 1])) parts.pop();
  const dot = parts[0].indexOf('.');
  const names = [parts[0].slice(dot + 1), ...parts.slice(1)];
  return { target: parts[0].slice(0, dot), types: names.slice(0, -1), method: names[names.length - 1] };
}

/** The compiler's errors, as `file:line:col: error: message`. Syntax errors come as `error: file:line:col message`. */
export function compileErrors(output: readonly string[]): string[] {
  const out = new Set<string>();
  for (const l of output) {
    const m = /^(.+?\.swift:\d+(?::\d+)?): error: (.*)$/.exec(l) ?? /^error: (.+?\.swift:\d+(?::\d+)?):? (.*)$/.exec(l);
    if (m && !/^-?\[\w/.test(m[2])) out.add(`${m[1]}: error: ${m[2]}`);
  }
  return [...out];
}

/** Text from a program, line by line, as it arrives in pieces. */
function lines(onLine: (l: string) => void) {
  let rest = '';
  return { add(text: string) { const all = (rest + text).split(/\r?\n/); rest = all.pop() ?? ''; all.forEach(onLine); }, end() { if (rest) onLine(rest); rest = ''; } };
}

const capture = (command: string, args: string[], cwd: string, c: RunContext) => {
  const out: string[] = [];
  return runProcess({ command, args, cwd, env: c.env, signal: c.signal, onLine: l => out.push(l) }).then(r => ({ ...r, out }));
};

/** Builds the tests, then starts XCTest's runner and the Swift Testing helper under LLDB, as `swift test` would start them. */
async function debugRun(p: SwiftProject, c: RunContext, events: string, plan: RunPlan, results: SwiftResults) {
  const swift = c.settings('swift.path', '').trim() || 'swift';
  const built: string[] = [];
  c.onOutput(`> ${swift} build --build-tests`);
  const b = await runProcess({ command: swift, args: ['build', '--build-tests'], cwd: p.dir, env: c.env, signal: c.signal, onLine: l => { c.onOutput(l); built.push(l); } });
  if (b.cancelled) return { cancelled: true, results: [], messages: [] };
  if (b.exitCode !== 0) return { cancelled: false, results: [], messages: [], problem: b.error ?? ['The build failed.', ...compileErrors(built).slice(0, 5)].join('\n') };
  const bin = (await capture(swift, ['build', '--show-bin-path'], p.dir, c)).out.pop()?.trim() ?? '';
  const bundles = (() => { try { return fs.readdirSync(bin).filter(f => f.endsWith('.xctest')); } catch { return []; } })();
  const bundle = bundles.find(f => f.endsWith('PackageTests.xctest')) ?? bundles[0];
  if (!bundle) return { cancelled: false, results: [], messages: [], problem: `No test bundle in ${bin}.` };
  const xcrun = async (...args: string[]) => (await capture('xcrun', args, p.dir, c)).out.pop()?.trim() ?? '';
  const [platform, swiftPath, xctest] = [await xcrun('--show-sdk-platform-path'), await xcrun('--find', 'swift'), await xcrun('--find', 'xctest')];
  const env = { ...c.env, ...plan.env, DYLD_FRAMEWORK_PATH: path.join(platform, 'Developer/Library/Frameworks'), DYLD_LIBRARY_PATH: path.join(platform, 'Developer/usr/lib') };
  const { xcTests, swiftTests, xcScenarios, testingScenarios } = plan;
  const bundlePath = path.join(bin, bundle);
  const launches: { program: string; args: string[] }[] = [];
  if (!xcTests || xcTests.length || xcScenarios.length) {
    // CucumberSwift's XCTest runner makes its tests only in a run of every test.
    const only = xcTests && !xcScenarios.length && xcTests.map(t => `${t.namespace}.${t.classPath.join('.')}/${t.method}`).join(',');
    launches.push({ program: xctest, args: [...(only ? ['-XCTest', only] : []), bundlePath] });
  }
  if (!swiftTests || swiftTests.length || testingScenarios.length) {
    const helper = path.join(path.dirname(swiftPath), '../libexec/swift/pm/swiftpm-testing-helper');
    const own = swiftTests ? [...swiftFilters(swiftTests, plan.whole), ...plan.scenarioFilters] : [];
    launches.push({ program: helper, args: ['--test-bundle-path', path.join(bundlePath, 'Contents/MacOS', bundle.replace(/\.xctest$/, '')), '--testing-library', 'swift-testing', '--event-stream-output-path', events, '--event-stream-version', '0', ...own.flatMap(f => ['--filter', f])] });
  }
  for (const l of launches) {
    if (c.signal.aborted) break;
    const out = lines(line => { c.onOutput(line); results.line(line); });
    c.onOutput(`> ${l.program} ${l.args.join(' ')}`);
    const session = await c.startDebugging({ type: 'lldb-dap', request: 'launch', program: l.program, args: l.args, cwd: p.dir, env, stopOnEntry: false }, { onOutput: (text, category) => { if (category === 'stdout' || category === 'stderr') out.add(text); } });
    if (!session.started) return { cancelled: false, results: results.results, messages: [], problem: 'The LLDB debugger did not start.' };
    await Promise.race([session.ended, new Promise<void>(r => { if (c.signal.aborted) r(); else c.signal.addEventListener('abort', () => r(), { once: true }); })]);
    out.end();
  }
  return { cancelled: c.signal.aborted, results: results.results, messages: [] };
}

interface RunPlan {
  whole: ReadonlySet<string>;
  /** Chosen tests by kind; undefined when every test runs. */
  xcTests?: TestInfo[];
  swiftTests?: TestInfo[];
  xcScenarios: TestInfo[];
  testingScenarios: TestInfo[];
  scenarioFilters: string[];
  filters: string[];
  extra: string[];
  env: Record<string, string>;
  report?: string;
  /** The run cannot choose tests by name, so results of others are left out. */
  unfiltered: boolean;
}

const targetOf = (p: SwiftProject, t: TestInfo) => p.targets.find(x => t.file?.startsWith(x.dir + path.sep));

/** What `swift test` needs to run the chosen tests, CucumberSwift's scenarios among them. */
export function runPlan(p: SwiftProject, c: Pick<RunContext, 'tests' | 'selectors' | 'resultsDir'>): RunPlan {
  const whole = new Set((c.selectors ?? []).flatMap(s => (s.kind === 'class' ? [s.className] : [])));
  const cucumber = p.targets.some(t => t.cucumber);
  const report = cucumber ? path.join(c.resultsDir, 'cucumber.json') : undefined;
  const env: Record<string, string> = report ? { CUCUMBER_REPORT_PATH: report } : {};
  const none = { whole, xcScenarios: [], testingScenarios: [], scenarioFilters: [], extra: [], env, report, unfiltered: false };
  if (!c.selectors) return { ...none, filters: [] };
  const scenarios = c.tests.filter(t => t.bdd);
  const xcScenarios = scenarios.filter(t => targetOf(p, t)?.cucumber === 'xctest');
  const testingScenarios = scenarios.filter(t => targetOf(p, t)?.cucumber === 'testing');
  const xcTests = c.tests.filter(t => !t.bdd && !isSwiftTesting(t));
  const swiftTests = c.tests.filter(isSwiftTesting);
  if (cucumber) env.CUCUMBER_SCENARIOS = scenarioList(scenarios);
  const scenarioFilters = [...new Set(testingScenarios.map(t => `^${escape(targetOf(p, t)!.name)}\\.CucumberFeatures/`))];
  const plan = { ...none, xcTests, swiftTests, xcScenarios, testingScenarios, scenarioFilters };
  // CucumberSwift's XCTest runner makes its tests only in a run of every test, so it can take no filter.
  if (xcScenarios.length) return { ...plan, filters: [], unfiltered: true, extra: swiftTests.length || testingScenarios.length ? [] : ['--disable-swift-testing'] };
  return { ...plan, filters: [...swiftFilters(c.tests, whole), ...scenarioFilters] };
}

/** Adds the scenarios' results from CucumberSwift's report. */
function readCucumberReport(plan: RunPlan, c: RunContext, results: SwiftResults): void {
  if (!plan.report) return;
  let report: unknown;
  try { report = JSON.parse(fs.readFileSync(plan.report, 'utf8')); } catch { return; }
  for (const r of cucumberResults(report, c.tests)) results.add(r);
}

async function run(p: SwiftProject, c: RunContext) {
  const events = path.join(c.resultsDir, 'events.jsonl');
  fs.writeFileSync(events, '');
  const plan = runPlan(p, c);
  const results = new SwiftResults(c.tests, r => c.onLive({ outcome: r.outcome, test: { className: r.className, method: r.method } }), plan.unfiltered);
  if (c.debug) {
    const tail = new ReportTail<any>(events, e => results.event(e));
    try {
      const r = await debugRun(p, c, events, plan, results);
      if (!r.cancelled && !r.problem) readCucumberReport(plan, c, results);
      return { ...r, results: results.results };
    } finally { tail.stop(); }
  }
  const swift = c.settings('swift.path', '').trim() || 'swift';
  const args = ['test', '--event-stream-output-path', events, '--event-stream-version', '0', ...plan.extra, ...c.settings<string[]>('swift.testArguments', []).filter(a => typeof a === 'string'), ...plan.filters.flatMap(f => ['--filter', f])];
  const tail = new ReportTail<any>(events, e => results.event(e));
  const said: string[] = [];
  c.onOutput(`> ${swift} ${args.join(' ')}`);
  let r;
  try {
    r = await runProcess({ command: swift, args, cwd: p.dir, env: { ...c.env, ...plan.env }, signal: c.signal, onLine: l => { c.onOutput(l); said.push(l); results.line(l); } });
  } finally {
    tail.stop();
  }
  if (!r.cancelled) readCucumberReport(plan, c, results);
  const errors = compileErrors(said);
  const problem = r.cancelled || results.results.length ? undefined : r.error ?? (r.exitCode ? ['The build failed before any test ran.', ...errors.slice(0, 5)].join('\n') : undefined);
  return { cancelled: r.cancelled, results: results.results, messages: [], problem };
}

function explain(file: string, checks: Checks, c: ExplainContext<SwiftProject>): void {
  const dir = c.projectDirs.filter(d => file.startsWith(d + path.sep)).sort((a, b) => b.length - a.length)[0];
  if (!dir) { checks.no('There is no Package.swift in its folder or above it.', 'Only Swift packages are supported, not Xcode projects.'); return; }
  const manifest = path.join(dir, 'Package.swift');
  const p = c.projects.find(x => x.dir === dir);
  if (!p) { checks.no('The package has no test targets.', undefined, manifest); return; }
  checks.yes(`It is in the package ${p.name}.`, manifest);
  const target = p.targets.find(t => file.startsWith(t.dir + path.sep));
  if (!target) { checks.no(`It is in none of the test targets: ${listed(p.targets.map(t => `${t.name} (${relativeTo(dir, t.dir)})`))}.`, undefined, manifest); return; }
  checks.yes(`It is in the test target ${target.name}.`, manifest);
  if (file.endsWith('.feature')) {
    if (!target.cucumber) { checks.no(`${target.name} does not use CucumberSwift.`, 'Add CucumberSwift to the target\'s dependencies.', manifest); return; }
    checks.yes(`${target.name} uses CucumberSwift.`, manifest);
    if (!checkFeature(file, checks, c.read)) return;
  }
  checks.project = p.path;
}

export const swiftAdapter: LanguageAdapter<SwiftProject> = {
  id: 'swift',
  label: 'Swift',
  watch: ['**/*.swift'],
  isProjectFile: f => path.basename(f) === 'Package.swift',
  isSourceFile: f => f.endsWith('.swift') && path.basename(f) !== 'Package.swift',
  skippedDirs,
  findProjects: (root, settings) => findSwiftProjects(root, settings),
  extensions: ['.swift', '.feature'],
  explain,
  testsLookLike: 'functions marked @Test, or methods named test… without parameters in a class derived from XCTestCase.',
  scan: scanSwiftProject,
  run,
  debugger: { extension: 'llvm-vs-code-extensions.lldb-dap', name: 'LLDB DAP' },
};
