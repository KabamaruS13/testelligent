import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkFeature, slashes } from '../bdd/features';
import { exampleResultName } from '../bdd/gherkin';
import type { ExplainContext, LanguageAdapter, RunContext, RunOutcome, ScanContext, ScanOutput, Settings, SourceProject } from '../languages/adapter';
import { argumentRules, byDefault, config, listed, relativeTo, type Checks, type Rule } from '../languages/explain';
import { listFiles } from '../languages/files';
import { plain, runProcess } from '../languages/process';
import { classNameOf, type TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';
import { godogFeatureFiles, goRunId, parseGoRunId, scanGodog, type GoRunId } from './godog';
import { scanGo, settleSuites, type GoScan } from './scan';

export interface GoProject extends SourceProject {
  /** The module path from go.mod, such as `example.com/calc`. */
  module: string;
}

/** Folders the go tool leaves out, besides those starting with `.` or `_`. */
export const skippedDirs = new Set(['vendor', 'testdata', 'node_modules']);
const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const goIgnores = (root: string, file: string) => path.relative(root, path.dirname(file)).split(path.sep).some(d => d.startsWith('_'));

/** Finds Go modules: folders with a go.mod. */
export function findGoProjects(root: string, settings: Settings = (_, fallback) => fallback): { projects: GoProject[]; projectDirs: string[] } {
  const mods = listFiles(root, n => n === 'go.mod', { skip: skippedDirs }).filter(f => !goIgnores(root, f));
  const projects: GoProject[] = [];
  for (const mod of mods) {
    const dir = path.dirname(mod);
    const module = /^module\s+"?([^\s"]+)"?/m.exec(read(mod))?.[1];
    if (!module) continue;
    const name = module.split('/').filter(s => !/^v\d+$/.test(s)).pop() ?? path.basename(dir);
    const rules: Rule[] = [
      { name: 'Module', values: [module], source: config(mod) },
      { name: 'Test files', values: ['**/*_test.go'], source: byDefault('Go') },
      ...argumentRules(settings, 'go.testArguments'),
    ];
    projects.push({ path: `${dir}#go`, name, dir, file: mod, framework: 'go test', module, rules });
  }
  return { projects, projectDirs: mods.map(m => path.dirname(m)) };
}

/** The module's test files. */
const testFiles = (p: GoProject, projectDirs: readonly string[]) => listFiles(p.dir, n => n.endsWith('_test.go'), { skip: skippedDirs, nested: projectDirs }).filter(f => !goIgnores(p.dir, f));

/** The import path of the package in a folder of the module. */
export const packageOf = (p: GoProject, dir: string) => {
  const rel = slashes(path.relative(p.dir, dir));
  return rel ? `${p.module}/${rel}` : p.module;
};
/** The folder of a package of the module. */
export const packageDir = (p: GoProject, pkg: string) => (pkg === p.module ? p.dir : path.join(p.dir, ...pkg.slice(p.module.length + 1).split('/')));

/** Where to find a test's results; tests read from source all say so in their run id. */
export const idOf = (t: Pick<TestInfo, 'runId' | 'namespace' | 'method'>): GoRunId => parseGoRunId(t.runId) ?? { pkg: t.namespace, test: t.method };

const featureRule = 'Feature files';

export function scanGoProject(p: GoProject, context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const files = testFiles(p, context.projectDirs);
  const byDir = new Map<string, string[]>();
  for (const f of files) byDir.set(path.dirname(f), [...(byDir.get(path.dirname(f)) ?? []), f]);
  const frameworks = new Set<string>();
  const features: Rule[] = [];
  let godog = false;
  for (const [dir, list] of byDir) {
    const pkg = packageOf(p, dir);
    const scans: { file: string; scan: GoScan }[] = [];
    for (const file of list) {
      let scan: GoScan;
      try { scan = scanGo(context.read(file)); } catch (e) { out.notes.push(`Could not read ${file}: ${(e as Error).message}`); continue; }
      for (const x of [...scan.tests, ...scan.methods, ...scan.structs]) x.file = file;
      scans.push({ file, scan });
    }
    const { suites, runnerTests } = settleSuites(scans.map(s => s.scan));
    for (const { file, scan } of scans) {
      for (const t of scan.tests) {
        if (runnerTests.has(t.name)) continue;
        frameworks.add('go test');
        out.tests.push({ namespace: pkg, classPath: [], className: pkg, method: t.name, file, line: t.line, column: t.column, categories: [], parameterized: t.subtests, runId: goRunId({ pkg, test: t.name }) });
      }
      for (const g of scan.godog) {
        const bdd = scanGodog(p.dir, pkg, dir, g, context);
        out.tests.push(...bdd.tests);
        out.classes.push(...bdd.classes.filter(c => !out.classes.some(x => x.className === c.className)));
        out.notes.push(...bdd.notes);
        godog = true;
        features.push({ name: featureRule, values: [...g.paths, ...(g.tags ? [`tags: ${g.tags}`] : [])], source: config(file, `${g.test} in ${relativeTo(p.dir, file)}`) });
      }
    }
    for (const s of suites) {
      frameworks.add('testify');
      const className = classNameOf(pkg, [s.type]);
      if (s.file) out.classes.push({ className, file: s.file, line: s.line, column: s.column });
      for (const m of s.methods) {
        out.tests.push({ namespace: pkg, classPath: [s.type], className, method: m.name, file: m.file ?? s.file ?? '', line: m.line, column: m.column, categories: [], parameterized: m.subtests, runId: goRunId({ pkg, test: s.runner, subs: [m.name] }) });
      }
    }
  }
  if (godog) frameworks.add('godog');
  p.framework = [...frameworks].sort().join(', ') || 'go test';
  p.bdd = godog ? 'godog' : undefined;
  p.rules = [...(p.rules ?? []).filter(r => r.name !== featureRule), ...features];
  return out;
}

function explain(file: string, checks: Checks, c: ExplainContext<GoProject>): void {
  const dir = c.projectDirs.filter(d => file.startsWith(d + path.sep)).sort((a, b) => b.length - a.length)[0];
  const p = c.projects.find(x => x.dir === dir);
  const feature = file.endsWith('.feature');
  // A godog test may read features from anywhere, even from outside its module.
  if (feature) {
    const runners: string[] = [];
    for (const module of c.projects) for (const test of testFiles(module, c.projectDirs)) {
      for (const g of scanGo(c.read(test)).godog) {
        runners.push(`${g.test} (${listed(g.paths)})`);
        if (!godogFeatureFiles(path.dirname(test), g.paths).includes(file)) continue;
        checks.yes(`${g.test} in ${relativeTo(c.root, test)} runs it with godog.`, test);
        if (checkFeature(file, checks, c.read)) checks.project = module.path;
        return;
      }
    }
    checks.no(runners.length ? `It is outside the paths of the godog tests: ${listed(runners)}.` : 'No test runs godog.', 'Testelligent looks for a test that runs godog.TestSuite with TestingT set, and reads its Paths when they are written out there.');
    return;
  }
  if (!p) { checks.no('There is no go.mod in its folder or above it.'); return; }
  checks.yes(`It is in the module ${p.module}.`, p.file);
  if (!file.endsWith('_test.go')) { checks.no('Its name does not end in _test.go.', 'Go takes tests only from such files.'); return; }
  checks.yes('Its name ends in _test.go.');
  if (goIgnores(p.dir, file)) { checks.no('It is in a folder whose name starts with _, which Go leaves out.'); return; }
  checks.project = p.path;
}

/** RE2 has the same escapes as JavaScript for these. */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactly = (names: Iterable<string>) => { const list = [...names].map(escape); return list.length === 1 ? `^${list[0]}$` : `^(${list.join('|')})$`; };

export interface GoInvocation {
  /** Import paths, or `./...` for the whole module. */
  packages: string[];
  /** The `-run` pattern; none runs every test. */
  run?: string;
}

/**
 * The `go test` runs that cover the chosen tests. `-run` takes one pattern, matched level by level, so a test
 * run whole and the chosen subtests of another (suite methods, scenarios) need runs of their own.
 */
export function goInvocations(c: Pick<RunContext, 'tests' | 'selectors'>): GoInvocation[] {
  if (!c.selectors) return [{ packages: ['./...'] }];
  const packages = new Map<string, { whole: Set<string>; subs: Map<string, Set<string>> }>();
  for (const t of c.tests) {
    const id = idOf(t);
    const pkg = packages.get(id.pkg) ?? { whole: new Set(), subs: new Map() };
    packages.set(id.pkg, pkg);
    if (!id.subs) pkg.whole.add(id.test);
    else for (const s of id.subs) pkg.subs.set(id.test, (pkg.subs.get(id.test) ?? new Set()).add(s));
  }
  const runs = new Map<string, string[]>();
  const add = (run: string, pkg: string) => runs.set(run, [...(runs.get(run) ?? []), pkg]);
  for (const [pkg, { whole, subs }] of packages) {
    if (whole.size) add(exactly(whole), pkg);
    for (const [test, names] of subs) {
      if (whole.has(test)) continue;
      // A name with a slash is matched part by part, so it cannot share an alternation.
      const plainNames = [...names].filter(n => !n.includes('/'));
      if (plainNames.length) add(`${exactly([test])}/${exactly(plainNames)}`, pkg);
      for (const n of names) if (n.includes('/')) add([test, ...n.split('/')].map(x => exactly([x])).join('/'), pkg);
    }
  }
  return [...runs].map(([run, pkgs]) => ({ run, packages: pkgs }));
}

interface GoEvent { Action?: string; Package?: string; ImportPath?: string; Test?: string; Output?: string; OutputType?: string; Elapsed?: number; FailedBuild?: string }
interface Line { text: string; type?: string }

const frame = /^(=== (RUN|PAUSE|CONT|NAME)\b|--- (PASS|FAIL|SKIP|BENCH):|PASS$|FAIL$|ok\s|FAIL\s)/;
const logLine = /^ {4}(\S[^:\n]*\.go):(\d+): ?(.*)$/;

/** Turns `go test -json` events into results. */
export class GoResults {
  readonly results: TestResult[] = [];
  readonly messages: string[] = [];
  readonly buildOutput: string[] = [];
  private readonly whole = new Map<string, TestInfo>();
  private readonly subs = new Map<string, { test: TestInfo; name: string; row?: number }>();
  private readonly runners = new Set<string>();
  private readonly lines = new Map<string, Line[]>();
  private readonly parent = new Map<string, string | undefined>();
  private readonly hasCases = new Set<string>();
  /** Runners of suites and scenarios with a failed result under them. */
  private readonly failedUnder = new Set<string>();
  private readonly packageOutput = new Map<string, string[]>();
  private readonly reportedPackages = new Set<string>();
  private typed = false;

  /** With `chosenOnly`, results of tests that were not chosen are left out, for runs whose pattern matches more. */
  constructor(tests: readonly TestInfo[], private readonly p: GoProject, private readonly onResult: (r: TestResult) => void, private readonly chosenOnly = false) {
    for (const t of tests) {
      const id = idOf(t);
      if (!id.subs) { this.whole.set(`${id.pkg}\0${id.test}`, t); continue; }
      this.runners.add(`${id.pkg}\0${id.test}`);
      id.subs.forEach((s, i) => this.subs.set(`${id.pkg}\0${id.test}\0${s}`, { test: t, name: t.bdd?.examples.length ? exampleResultName(t.title ?? t.method, t.bdd.examples[i]) : t.method, row: t.bdd?.examples.length ? i : undefined }));
    }
  }

  /** A line of output that is not an event, such as the build errors of older Go versions. */
  text(line: string): void {
    if (line.trim()) this.buildOutput.push(line);
  }

  event(e: GoEvent): void {
    const pkg = e.Package ?? '';
    if (e.Action === 'build-output') { for (const l of (e.Output ?? '').split('\n')) this.text(l); return; }
    if (e.OutputType) this.typed = true;
    if (!e.Test) {
      if (e.Action === 'output' && e.Output) this.packageOutput.set(pkg, [...(this.packageOutput.get(pkg) ?? []), plain(e.Output.replace(/\n$/, ''))]);
      if (e.Action === 'fail') this.packageFailed(pkg, e);
      return;
    }
    const key = `${pkg}\0${e.Test}`;
    switch (e.Action) {
      case 'run': {
        // The parent is the innermost test still running whose name this one extends; a subtest's own name may hold a slash.
        let parent: string | undefined;
        for (let at = e.Test.lastIndexOf('/'); at > 0; at = e.Test.lastIndexOf('/', at - 1)) {
          const candidate = `${pkg}\0${e.Test.slice(0, at)}`;
          if (this.lines.has(candidate)) { parent = e.Test.slice(0, at); break; }
        }
        this.parent.set(key, parent);
        this.lines.set(key, []);
        break;
      }
      case 'output':
        if (!this.lines.has(key)) this.lines.set(key, []);
        this.lines.get(key)!.push({ text: plain((e.Output ?? '').replace(/\n$/, '')), type: e.OutputType });
        break;
      case 'pass': case 'fail': case 'skip':
        this.finished(pkg, e.Test, e.Action === 'pass' ? 'passed' : e.Action === 'fail' ? 'failed' : 'skipped', (e.Elapsed ?? 0) * 1000);
        break;
    }
  }

  private chain(pkg: string, test: string): string[] {
    const out = [test];
    for (let p = this.parent.get(`${pkg}\0${test}`); p !== undefined; p = this.parent.get(`${pkg}\0${p}`)) out.unshift(p);
    return out;
  }

  private finished(pkg: string, test: string, outcome: Outcome, durationMs: number): void {
    const key = `${pkg}\0${test}`;
    const lines = this.lines.get(key) ?? [];
    this.lines.delete(key);
    this.reportedPackages.add(pkg);
    const chain = this.chain(pkg, test);
    const top = chain[0];
    const runner = this.runners.has(`${pkg}\0${top}`);
    const owner = runner ? chain[1] : top;
    if (owner === undefined) {
      // The test that runs a suite or godog: worth telling only when it fails on its own, such as in SetupSuite.
      if (outcome === 'failed' && !this.failedUnder.has(`${pkg}\0${top}`)) { const m = this.describe(pkg, lines, outcome).message; if (m) this.messages.push(`${top}: ${m}`); }
      return;
    }
    const depth = chain.indexOf(owner);
    if (chain.length > depth + 2) {
      // Deeper subtests count as part of the case they are in.
      const up = this.lines.get(`${pkg}\0${chain[chain.length - 2]}`);
      if (up) up.push(...lines);
      return;
    }
    const target = runner ? this.subs.get(`${pkg}\0${top}\0${owner.slice(top.length + 1)}`) : (() => { const t = this.whole.get(`${pkg}\0${top}`); return t && { test: t, name: t.method, row: undefined }; })();
    if (!target && (this.chosenOnly || runner)) return;
    const info = target?.test;
    const r = this.describe(pkg, lines, outcome, info, target?.row);
    if (runner && outcome === 'failed') this.failedUnder.add(`${pkg}\0${top}`);
    const base = info ? { namespace: info.namespace, classPath: info.classPath, className: info.className, method: info.method } : { namespace: pkg, classPath: [], className: pkg, method: top };
    if (test !== owner) {
      this.hasCases.add(`${pkg}\0${owner}`);
      this.emit({ ...base, displayName: test.slice(owner.length + 1), outcome, durationMs, ...r });
      return;
    }
    // A test with subtests has a result of its own only when it failed outside them.
    if (this.hasCases.has(`${pkg}\0${owner}`) && !(outcome === 'failed' && r.message)) return;
    this.emit({ ...base, displayName: target?.name ?? top, outcome, durationMs, ...r });
  }

  private emit(r: TestResult): void {
    this.results.push(r);
    this.onResult(r);
  }

  /** Message, location and output of a test from its lines. */
  private describe(pkg: string, lines: readonly Line[], outcome: Outcome, info?: TestInfo, row?: number) {
    const dir = packageDir(this.p, pkg);
    const errors: string[] = [];
    const stack: string[] = [];
    const out: string[] = [];
    let skip: string | undefined;
    let afterFail: string[] | undefined;
    let panic: string[] | undefined;
    let inError = false;
    for (const { text, type } of lines) {
      if (type === 'frame' || (!this.typed && frame.test(text.trim()))) { if (/^--- FAIL/.test(text.trim())) afterFail = []; inError = false; continue; }
      if (panic) { panic.push(text); continue; }
      if (/^panic: /.test(text)) { panic = [text]; continue; }
      const log = logLine.exec(text);
      const isError = this.typed ? type === 'error' || type === 'error-continue' : outcome === 'failed' && (!!log || (inError && /^ {8}/.test(text)));
      if (isError) {
        if (type === 'error' || (!type && log)) {
          inError = true;
          if (log) {
            errors.push(log[3]);
            const file = path.join(dir, log[1]);
            if (fs.existsSync(file)) stack.push(`at ${file}:${log[2]}`);
          } else errors.push(text.trim());
        } else errors.push(text.replace(/^ {8}/, ''));
        continue;
      }
      inError = false;
      if (log && outcome === 'skipped') skip = log[3];
      const shown = log ? text.slice(4) : text;
      if (afterFail) afterFail.push(shown);
      else out.push(shown);
    }
    let message = errors.join('\n').trim();
    if (panic) {
      const text = panic.slice(0, Math.max(1, panic.findIndex((l, i) => i > 0 && !l.trim()))).join('\n');
      message = [message, text].filter(Boolean).join('\n');
      const own = panic.map(l => /^\t(.+\.go):(\d+)/.exec(l)).find(m => m && m[1].startsWith(this.p.dir + path.sep));
      if (own) stack.unshift(`at ${own[1]}:${own[2]}`);
    }
    if (!message && outcome === 'failed' && afterFail?.length) message = afterFail.join('\n').trim();
    else if (afterFail) out.push(...afterFail);
    if (info?.bdd && info.file && outcome === 'failed') {
      const line = row !== undefined ? info.bdd.examples[row]?.line : info.line;
      if (line !== undefined) stack.unshift(`at ${info.file}:${line + 1}`);
    }
    return {
      message: (outcome === 'skipped' ? skip : message) || undefined,
      stackTrace: outcome === 'failed' && stack.length ? [...new Set(stack)].join('\n') : undefined,
      stdout: out.join('\n').trim() || undefined,
    };
  }

  private packageFailed(pkg: string, e: GoEvent): void {
    const output = (this.packageOutput.get(pkg) ?? []).filter(l => !frame.test(l.trim()));
    if (e.FailedBuild || output.some(l => /\[(build|setup) failed\]/.test(l))) return; // told by the build output
    // A panic or timeout outside any test stops the package; the tests after it have no results.
    const text = output.join('\n').trim();
    if (text) this.messages.push(`${pkg}: ${text.split('\n').slice(0, 20).join('\n')}`);
  }

  /** The compiler's errors, as `file:line:col: error: message` with full paths. */
  compileErrors(): string[] {
    const out = new Set<string>();
    for (const l of this.buildOutput) {
      const m = /^(.+?\.go):(\d+)(?::(\d+))?: (.*)$/.exec(l.trim());
      if (!m) continue;
      const file = path.isAbsolute(m[1]) ? m[1] : path.join(this.p.dir, m[1]);
      out.add(`${file}:${m[2]}${m[3] ? ':' + m[3] : ''}: error: ${m[4]}`);
    }
    return [...out];
  }
}

const goCommand = (c: Pick<RunContext, 'settings'>) => c.settings('go.path', '').trim() || 'go';
const testArguments = (c: Pick<RunContext, 'settings'>) => c.settings<string[]>('go.testArguments', []).filter(a => typeof a === 'string');

/** Feeds a test binary's `-test.v=test2json` output through `go tool test2json`, for runs under the debugger. */
function test2json(go: string, pkg: string, cwd: string, env: Record<string, string>, onEvent: (e: GoEvent) => void) {
  const child = spawn(go, ['tool', 'test2json', '-t', '-p', pkg], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let rest = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    const all = (rest + chunk).split('\n');
    rest = all.pop() ?? '';
    for (const l of all) { try { onEvent(JSON.parse(l) as GoEvent); } catch { /* not an event */ } }
  });
  const ended = new Promise<void>(resolve => { child.on('close', () => resolve()); child.on('error', () => resolve()); });
  return {
    write(text: string) { if (!child.stdin.destroyed) child.stdin.write(text); },
    async end() { child.stdin.end(); await ended; },
  };
}

/** Runs the chosen tests under Delve through the Go extension, one package and pattern at a time. */
async function debugRun(p: GoProject, c: RunContext, results: GoResults): Promise<RunOutcome> {
  const go = goCommand(c);
  const tags = testArguments(c).filter(a => /^-?-tags[= ]/.test(a));
  const invocations = goInvocations(c).flatMap(inv => {
    const pkgs = inv.packages[0] === './...' ? [...new Set(c.tests.map(t => idOf(t).pkg))] : inv.packages;
    return pkgs.map(pkg => ({ pkg, run: inv.run }));
  });
  for (const { pkg, run } of invocations) {
    if (c.signal.aborted) break;
    const dir = packageDir(p, pkg);
    const args = [...(run ? ['-test.run', run] : []), '-test.v=test2json'];
    const json = test2json(go, pkg, dir, c.env, e => results.event(e));
    c.onOutput(`> dlv test ${pkg} -- ${args.join(' ')}`);
    const session = await c.startDebugging(
      { type: 'go', request: 'launch', mode: 'test', program: dir, args, env: c.env, cwd: dir, ...(tags.length ? { buildFlags: tags.join(' ') } : {}) },
      { onOutput: (text, category) => { if (category === 'stdout' || category === 'stderr') { json.write(text); for (const l of text.replace(/\u0016/g, '').split(/\r?\n/)) if (l) c.onOutput(l); } } },
    );
    if (!session.started) { await json.end(); return { cancelled: false, results: results.results, messages: results.messages, problem: 'The Go debugger did not start. The Go extension says why.' }; }
    await Promise.race([session.ended, new Promise<void>(r => { if (c.signal.aborted) r(); else c.signal.addEventListener('abort', () => r(), { once: true }); })]);
    await json.end();
  }
  return { cancelled: c.signal.aborted, results: results.results, messages: results.messages };
}

async function run(p: GoProject, c: RunContext): Promise<RunOutcome> {
  const results = new GoResults(c.tests, p, r => c.onLive({ outcome: r.outcome, test: { className: r.className, method: r.method } }), !!c.selectors);
  if (c.debug) return debugRun(p, c, results);
  const go = goCommand(c);
  let cancelled = false;
  let error: string | undefined;
  for (const inv of goInvocations(c)) {
    if (c.signal.aborted) { cancelled = true; break; }
    const args = ['test', '-json', ...(inv.run ? ['-run', inv.run] : []), ...testArguments(c), ...inv.packages];
    c.onOutput(`> ${go} ${args.join(' ')}`);
    const r = await runProcess({
      command: go, args, cwd: p.dir, env: c.env, signal: c.signal,
      onLine: l => {
        let e: GoEvent | undefined;
        if (l.startsWith('{')) { try { e = JSON.parse(l) as GoEvent; } catch { /* not an event */ } }
        if (!e) { c.onOutput(l); results.text(l); return; }
        if (e.Output !== undefined) c.onOutput(e.Output.replace(/\n$/, ''));
        results.event(e);
      },
    });
    cancelled ||= r.cancelled;
    error ??= r.error ?? (r.exitCode && !results.results.length && results.buildOutput.length ? results.buildOutput.slice(-5).join('\n') : undefined);
  }
  const errors = results.compileErrors();
  const problem = cancelled || results.results.length ? undefined : errors.length ? ['The build failed.', ...errors.slice(0, 5)].join('\n') : error;
  const messages = [...results.messages, ...(!problem && errors.length ? ['Some packages did not build:', ...errors.slice(0, 5)] : [])];
  return { cancelled, results: results.results, messages, problem };
}

export const goAdapter: LanguageAdapter<GoProject> = {
  id: 'go',
  label: 'Go',
  watch: ['**/*.{go,feature}', '**/go.mod'],
  isProjectFile: f => path.basename(f) === 'go.mod',
  isSourceFile: f => f.endsWith('_test.go') || f.endsWith('.feature'),
  skippedDirs,
  findProjects: (root, settings) => findGoProjects(root, settings),
  extensions: ['.go', '.feature'],
  explain,
  testsLookLike: 'functions such as func TestName(t *testing.T), examples with an // Output: comment, fuzz tests, or methods of a testify suite that a test runs.',
  scan: scanGoProject,
  run,
  debugger: { extension: 'golang.go', name: 'Go' },
};
