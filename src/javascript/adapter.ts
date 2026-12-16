import * as path from 'node:path';
import { ScenarioLines, scanFeatures, slashes } from '../bdd/features';
import { CucumberMessages } from '../bdd/messages';
import type { LanguageAdapter, RunContext, RunOutcome, ScanContext, ScanOutput } from '../languages/adapter';
import { ReportTail, runProcess } from '../languages/process';
import { linkify } from '../links';
import { classNameOf, type TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';
import { commandOf, explainJsFile, findJsProjects, findPackage, isJsProjectFile, labels, majorVersion, packages, skippedDirs, type JsProject } from './projects';
import { scanJavaScript, titlePattern, type JsScan } from './scan';

/** The last scan of each file that worked: saves reading unchanged files again, and keeps tests while a line is half typed. */
const lastGood = new Map<string, { text: string; scan: JsScan }>();

export function scanJsProject(p: JsProject, context: ScanContext): ScanOutput {
  if (p.framework === 'cucumber') return scanFeatures(p.dir, p.files, context);
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  for (const file of p.files) {
    let scan: JsScan | undefined;
    try {
      const text = context.read(file);
      const known = lastGood.get(file);
      scan = known?.text === text ? known.scan : scanJavaScript(text, file);
      lastGood.set(file, { text, scan });
    } catch (e) {
      scan = lastGood.get(file)?.scan;
      out.notes.push(`Could not read the tests in ${file}: ${(e as Error).message}`);
    }
    if (!scan) continue;
    const namespace = slashes(path.relative(p.dir, file));
    for (const g of scan.groups) out.classes.push({ className: classNameOf(namespace, g.groups), file, line: g.line, column: g.column });
    for (const t of scan.tests) out.tests.push({
      namespace, classPath: t.groups, className: classNameOf(namespace, t.groups), method: t.title, file, line: t.line, column: t.column, categories: t.tags, parameterized: t.dynamic,
    });
  }
  return out;
}

/** One line from a reporter in resources/javascript. */
interface Event {
  path: string;
  titles?: string[];
  /** One-based. */
  line?: number;
  /** Playwright: the browser project, when there are several. */
  project?: string;
  outcome?: Outcome;
  ms?: number;
  message?: string;
  stack?: string;
  out?: string;
  err?: string;
  /** A file that could not be loaded. */
  error?: string;
  /** Jest: something printed, and the stack that tells where. */
  log?: string;
  origin?: string;
  stderr?: boolean;
}

/** Turns reporter events into results, named the way the source scan names tests. */
export class JsEventMapper {
  private readonly exact = new Map<string, TestInfo>();
  private readonly dynamic = new Map<string, { test: TestInfo; levels: string[]; patterns: RegExp[] }[]>();
  private readonly reported = new Map<TestInfo, TestResult[]>();
  readonly results: TestResult[] = [];
  readonly messages: string[] = [];

  constructor(private readonly project: JsProject, private readonly tests: readonly TestInfo[], private readonly selected: boolean) {
    for (const t of tests) {
      const levels = [...t.classPath, t.method];
      const key = JSON.stringify([t.namespace, ...levels]);
      if (!this.exact.has(key)) this.exact.set(key, t);
      if (t.parameterized) this.dynamic.set(t.namespace, [...(this.dynamic.get(t.namespace) ?? []), { test: t, levels, patterns: levels.map(l => new RegExp(`^${titlePattern(l)}$`)) }]);
    }
  }

  add(e: Event): TestResult[] {
    const added = this.map(e);
    this.results.push(...added);
    return added;
  }

  private map(e: Event): TestResult[] {
    if (e.log !== undefined) { this.log(e); return []; }
    if (e.error !== undefined) {
      const stuck = this.tests.filter(t => t.namespace === e.path && !this.reported.has(t));
      if (!stuck.length) this.messages.push(`${e.path || 'Run'}: ${e.error}`);
      return stuck.map(t => this.result(t, { ...e, outcome: 'failed', message: `${e.path} could not be loaded.\n${e.error!.split('\n')[0]}`, stack: e.error }, t.method));
    }
    const titles = e.titles ?? [];
    const suffix = e.project ? ` [${e.project}]` : '';
    const test = this.exact.get(JSON.stringify([e.path, ...titles]));
    if (test) return [this.result(test, e, test.method + suffix)];
    const rows = (this.dynamic.get(e.path) ?? []).filter(d => d.levels.length === titles.length && d.patterns.every((p, i) => p.test(titles[i])));
    if (rows.length) {
      // Several patterns can fit; the one starting closest above the reported line made the result.
      const line = (e.line ?? Infinity) - 1;
      const before = rows.filter(r => (r.test.line ?? 0) <= line).sort((a, b) => (b.test.line ?? 0) - (a.test.line ?? 0));
      const row = e.line === undefined ? rows[0] : before[0] ?? rows[0];
      const first = row.levels.findIndex((l, i) => l !== titles[i]);
      return [this.result(row.test, e, titles.slice(first < 0 ? -1 : first).join(' › ') + suffix)];
    }
    // Name filters leave the other tests of a file as skipped; those are not results.
    if (this.selected && e.outcome === 'skipped') return [];
    const classPath = titles.slice(0, -1);
    const method = titles[titles.length - 1] ?? '';
    return [{
      ...details(e), className: classNameOf(e.path, classPath), namespace: e.path, classPath, method, displayName: method + suffix,
      file: path.join(this.project.dir, ...e.path.split('/')), line: e.line === undefined ? undefined : e.line - 1,
    }];
  }

  /** Jest keeps output per file: gives a line of it to the test whose code printed it. */
  private log(e: Event): void {
    const places = (e.origin ?? '').split('\n').flatMap(l => linkify(l, this.project.dir)).flatMap(p => ('file' in p && slashes(path.relative(this.project.dir, p.file)) === e.path ? [p.line - 1] : []));
    const inFile = this.tests.filter(t => t.namespace === e.path && this.reported.has(t)).sort((a, b) => (b.line ?? 0) - (a.line ?? 0));
    const test = places.map(line => inFile.find(t => (t.line ?? 0) <= line)).find(Boolean);
    const results = test && this.reported.get(test);
    if (!results?.length) { this.messages.push(e.log!); return; }
    const key = e.stderr ? 'stderr' : 'stdout';
    results[0][key] = [results[0][key], e.log].filter(Boolean).join('\n');
  }

  private result(t: TestInfo, e: Event, displayName: string): TestResult {
    const r: TestResult = { ...details(e), className: t.className, namespace: t.namespace, classPath: t.classPath, method: t.method, displayName };
    this.reported.set(t, [...(this.reported.get(t) ?? []), r]);
    return r;
  }
}

/** Leaves out frames inside packages and Node itself, unless there are no others. */
export function ownFrames(stack: string | undefined): string | undefined {
  const lines = stack?.split('\n') ?? [];
  const foreign = (l: string) => /^\s+at /.test(l) && /[\\/]node_modules[\\/]|node:internal|\bnative\b|<anonymous>\)?$/.test(l);
  const own = lines.filter(l => !foreign(l));
  return own.some(l => /^\s+at /.test(l)) ? own.join('\n') : stack;
}

function details(e: Pick<Event, 'outcome' | 'ms' | 'message' | 'stack' | 'out' | 'err'>) {
  const text = (s: string | undefined) => (s && s.trim() ? s.replace(/^\n+|\s+$/g, '') : undefined);
  return { outcome: e.outcome ?? 'failed' as Outcome, durationMs: e.ms ?? 0, message: text(e.message), stackTrace: text(ownFrames(e.stack)), stdout: text(e.out), stderr: text(e.err) };
}

/** A name filter for exactly these tests, as Jest, Vitest and Mocha take it; undefined when it would be too long. */
export function nameFilter(tests: readonly TestInfo[], separator = ' ', limit = 20_000): string | undefined {
  const names = tests.map(t => [...t.classPath, t.method].map(l => (t.parameterized ? titlePattern(l) : l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join(separator));
  // VS Code gives a leading ^ in a debug argument a meaning of its own, so the filter must not start with one.
  // Vitest 1 puts a space in front of names.
  const filter = `(?:^ ?(?:${[...new Set(names)].join('|')})$)`;
  return filter.length > limit ? undefined : filter;
}

interface Plan { command: string; args: string[] }

function plan(p: JsProject, tests: readonly TestInfo[], selected: boolean, debug: boolean, resources: string, report: string, major: number): Plan {
  const reporter = (name: string) => path.join(resources, 'javascript', name);
  const files = selected ? [...new Set(tests.map(t => t.namespace))] : [];
  // Vitest joins names with ` > ` since version 5, and with a space before.
  const filter = selected ? nameFilter(tests, p.framework === 'vitest' ? '(?: > | )' : ' ') : undefined;
  switch (p.framework) {
    case 'jest': return { command: 'jest', args: [
      '--reporters=default', `--reporters=${reporter('jest-reporter.cjs')}`, '--testLocationInResults', '--verbose=false', '--coverage=false', '--passWithNoTests',
      ...(debug ? ['--runInBand', '--testTimeout=2147483647'] : []), ...(filter ? ['--testNamePattern', filter] : []), ...(files.length ? ['--runTestsByPath', ...files] : [])] };
    case 'vitest': return { command: 'vitest', args: [
      'run', '--reporter=default', `--reporter=${reporter('vitest-reporter.mjs')}`, ...(major >= 3 ? ['--includeTaskLocation'] : []), '--passWithNoTests', '--coverage.enabled=false',
      ...(debug ? ['--no-file-parallelism', '--testTimeout=0', '--hookTimeout=0'] : []), ...(filter ? ['--testNamePattern', filter] : []), ...files] };
    case 'mocha': return { command: 'mocha', args: [
      '--reporter', reporter('mocha-reporter.cjs'), ...(debug ? ['--no-parallel', '--timeout', '0'] : []), ...(filter ? ['--grep', filter] : []), ...files] };
    case 'playwright': {
      // Playwright picks tests by file and line; a whole describe block needs only its tests' lines.
      const places = selected ? [...new Set(tests.map(t => `${t.namespace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:${(t.line ?? 0) + 1}`))] : [];
      return { command: 'playwright', args: ['test', `--reporter=line,${reporter('playwright-reporter.cjs')}`, ...(debug ? ['--workers=1', '--timeout=0'] : []), ...(p.config ? ['--config', p.config] : []), ...places] };
    }
    case 'cucumber': return { command: 'cucumber-js', args: ['--format', `message:${report}`, '--format', 'progress', ...(debug ? ['--parallel', '0'] : []), ...(selected ? tests.map(t => t.runId!).filter(Boolean) : [])] };
  }
}

/** Runs Playwright projects of one package one after another: they share a results folder, which each run empties, and often a server's port. */
async function runInTurn(items: { project: JsProject; context: RunContext }[]): Promise<RunOutcome[]> {
  const outcomes: RunOutcome[] = [];
  for (const { project, context } of items) {
    if (context.signal.aborted) { outcomes.push({ cancelled: true, results: [], messages: [] }); continue; }
    try { outcomes.push(await javascriptAdapter.run(project, context)); } catch (e) { outcomes.push({ cancelled: false, results: [], messages: [], problem: (e as Error).message }); }
  }
  return outcomes;
}

export const javascriptAdapter: LanguageAdapter<JsProject> = {
  id: 'javascript',
  label: 'JavaScript and TypeScript',
  watch: ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx,feature}', '**/package.json', '**/.mocharc.*', '**/cucumber.{json,yml,yaml}'],
  isProjectFile: isJsProjectFile,
  isSourceFile: f => /\.([cm]?[jt]sx?|feature)$/.test(f),
  skippedDirs,
  filesDecideProjects: true,

  findProjects: (root, settings) => findJsProjects(root, settings),
  extensions: ['.js', '.cjs', '.mjs', '.jsx', '.ts', '.cts', '.mts', '.tsx', '.feature'],
  explain: (file, checks, c) => explainJsFile(file, checks, c.root),
  testsLookLike: 'test(…), it(…) and describe(…) calls written in the file itself. Tests made inside helper functions show up after the first run.',
  scan: scanJsProject,
  runTogether: { key: p => (p.framework === 'playwright' ? `${p.dir}#playwright` : p.path), run: runInTurn },

  async run(p, c) {
    const installed = findPackage(packages[p.framework], p.dir);
    if (!installed) throw new Error(`${labels[p.framework]} is not installed for ${p.name}. Run your package manager's install command in ${p.root ?? p.dir} first.`);
    const report = path.join(c.resultsDir, 'report.jsonl');
    const selected = c.selectors !== undefined;
    const { command, args } = plan(p, c.tests, selected, c.debug, c.resources, report, majorVersion(installed));
    const program = commandOf(installed, command);
    if (!program) throw new Error(`Could not find the ${command} command in ${installed}.`);
    const extra = c.settings<Record<string, unknown>>('javascript.extraArguments', {})[p.framework];
    if (Array.isArray(extra)) args.splice(p.framework === 'vitest' || p.framework === 'playwright' ? 1 : 0, 0, ...extra.filter((a): a is string => typeof a === 'string'));
    const env: Record<string, string> = { ...c.env, TESTELLIGENT_REPORT: p.framework === 'cucumber' ? '' : report, TESTELLIGENT_ROOT: p.dir, FORCE_COLOR: '0' };
    const node = c.settings('javascript.nodePath', '').trim() || 'node';

    const mapper = new JsEventMapper(p, c.tests, selected);
    const messages = new CucumberMessages();
    const lines = new ScenarioLines(p.framework === 'cucumber' ? c.tests : []);
    const scenarios: TestResult[] = [];
    const scenario = (uri: string, line: number, e: Partial<Event>): TestResult[] => {
      const hit = lines.find(slashes(path.isAbsolute(uri) ? path.relative(p.dir, uri) : path.normalize(uri)), line);
      if (!hit) return [];
      const r: TestResult = { ...details(e), className: hit.test.className, method: hit.test.method, displayName: hit.name };
      scenarios.push(r);
      return [r];
    };
    const tail = new ReportTail<any>(report, e => {
      let added: TestResult[];
      if (p.framework === 'cucumber') { const r = messages.add(e); added = r ? scenario(r.uri, r.line, r) : []; } else added = mapper.add(e);
      for (const r of added) c.onLive({ outcome: r.outcome, test: { className: r.className, method: r.method } });
    });

    const said: string[] = [];
    let cancelled = false;
    let failure: string | undefined;
    try {
      if (c.debug) {
        const session = await c.startDebugging({
          type: 'node', request: 'launch', program, args, cwd: p.dir, env, runtimeExecutable: node, console: 'internalConsole', autoAttachChildProcesses: true,
          skipFiles: ['<node_internals>/**', '**/node_modules/**'], outputCapture: 'std',
        });
        if (!session.started) failure = 'The debugger could not start.';
        else await Promise.race([session.ended, new Promise<void>(r => { if (c.signal.aborted) r(); else c.signal.addEventListener('abort', () => r(), { once: true }); })]);
        cancelled = c.signal.aborted;
      } else {
        c.onOutput(`> ${node} ${[program, ...args].join(' ')}`);
        const r = await runProcess({ command: node, args: [program, ...args], cwd: p.dir, env, signal: c.signal, onLine: l => { c.onOutput(l); if (l.trim()) said.push(l.trimEnd()); } });
        cancelled = r.cancelled;
        failure = r.error ?? (r.exitCode ? `${labels[p.framework]} stopped before any test ran. ${said.find(l => /error|cannot|not found|unexpected/i.test(l)) ?? said[said.length - 1] ?? ''}`.trim() : undefined);
      }
    } finally {
      tail.stop();
    }
    if (p.framework === 'cucumber' && !cancelled) {
      for (const s of messages.leftOut()) scenario(s.uri, s.line, { outcome: 'skipped', message: 'Left out by the Cucumber settings, such as a tag filter.' });
    }
    const results = [...mapper.results, ...scenarios];
    if (failure && !results.length && !cancelled) throw new Error([failure, ...mapper.messages.slice(0, 1), ...messages.errors.slice(0, 1)].join('\n'));
    return { cancelled, results, messages: [...mapper.messages, ...messages.errors] };
  },
};
