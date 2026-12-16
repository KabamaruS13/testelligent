import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFeature, featureGroup, featureReader, ScenarioLines, slashes } from '../bdd/features';
import type { LanguageAdapter, RunContext, RunOutcome, ScanContext, ScanOutput } from '../languages/adapter';
import { children, child, parseXml } from '../languages/xml';
import { ReportTail, runProcess } from '../languages/process';
import { classNameOf, type TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';
import { buildCommand, explainJvmFile, findJvmProjects, isJvmProjectFile, skippedDirs, type JvmProject } from './projects';
import { scanJvm, type JvmScan } from './scan';

/** A class that runs feature files. */
interface Runner { binary: string; kind: 'suite' | 'runner'; package: string }

/** What the last scan learned about a project that running it needs. */
interface Known { runners: Runner[]; kotest: Set<string>; classes: string[]; /** `class.method` of tests switched off in TestNG. */ disabled: Set<string> }
const nothing = (): Known => ({ runners: [], kotest: new Set(), classes: [], disabled: new Set() });
const known = new Map<string, Known>();
const scans = new Map<string, { text: string; scan: JvmScan }>();

/** The folder names of features count from: `src/test/resources`, as packages count from `src/test/java`. */
const sourceRoot = (file: string) => /^(.*[\\/]src[\\/][^\\/]+[\\/][^\\/]+)[\\/]/.exec(file)?.[1] ?? path.dirname(file);

/** `pkg.Outer$Inner`, the name the JVM has for a class. */
const binaryName = (t: Pick<TestInfo, 'namespace' | 'classPath'>, depth = t.classPath.length) => (t.namespace ? t.namespace + '.' : '') + t.classPath.slice(0, depth).join('$');

export function scanJvmProject(p: JvmProject, context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const info = nothing();
  for (const file of p.files) {
    let text: string;
    try { text = context.read(file); } catch (e) { out.notes.push(`Could not read ${file}: ${(e as Error).message}`); continue; }
    const before = scans.get(file);
    const scan = before?.text === text ? before.scan : scanJvm(text, file.endsWith('.kt'));
    scans.set(file, { text, scan });
    for (const c of scan.classes) {
      if (c.cucumber) info.runners.push({ binary: binaryName({ namespace: scan.package, classPath: c.classPath }), kind: c.cucumber, package: scan.package });
      if (c.abstract) continue;
      const className = classNameOf(scan.package, c.classPath);
      out.classes.push({ className, file, line: c.line, column: c.column, title: c.title });
      if (c.kotest) info.kotest.add(className);
    }
    for (const t of scan.tests) if (t.disabled) info.disabled.add(`${classNameOf(scan.package, t.classPath)}.${t.name}`);
    for (const t of scan.tests) out.tests.push({
      namespace: scan.package, classPath: t.classPath, className: classNameOf(scan.package, t.classPath), method: t.name, file, line: t.line, column: t.column,
      categories: t.tags, parameterized: t.parameterized, ...(t.title ? { title: t.title } : {}),
    });
  }
  if (p.features.length && info.runners.length) {
    const read = featureReader(context, out.notes);
    for (const file of p.features) {
      const f = read(file);
      if (!f) continue;
      const g = featureGroup(sourceRoot(file), file, f);
      const namespace = slashes(path.relative(sourceRoot(file), path.dirname(file))).split('/').join('.');
      const className = classNameOf(namespace, [g.location.title || path.basename(file)]);
      out.classes.push({ ...g.location, className });
      const seen = new Map<string, number>();
      for (const s of f.scenarios) {
        const n = (seen.get(s.title) ?? 0) + 1;
        seen.set(s.title, n);
        out.tests.push({ ...g.test(s, n > 1 ? `${s.title} #${n}` : s.title, `${slashes(path.relative(p.dir, file))}:${s.line + 1}`), namespace, className });
      }
    }
  } else if (p.features.length) out.notes.push(`${p.name}: its feature files are not listed, as no class runs Cucumber (@Suite with @IncludeEngines("cucumber"), or @RunWith(Cucumber.class)).`);
  info.classes = [...new Set(out.tests.filter(t => !t.bdd).map(t => binaryName(t, info.kotest.has(t.className) ? 1 : undefined)))];
  known.set(p.path, info);
  return out;
}

/** One line from the reporter in java-reporter. */
interface Event {
  /** The module's folder. */
  dir: string;
  engine?: string;
  class?: string;
  method?: string;
  /** Display names from the method or class down to the test. */
  names?: string[];
  uri?: string;
  line?: number;
  outcome: Outcome;
  ms?: number;
  message?: string;
  stack?: string;
  out?: string;
  err?: string;
  /** Something around the tests of a class broke. */
  around?: boolean;
}

/** Kotest puts the keyword in front of BehaviorSpec titles, and marks for focus and skipping before others. */
const plainTitle = (s: string) => s.replace(/^(Given|When|Then|And|Feature|Scenario|Describe|Context|Expect): /, '').replace(/^(f:|!)\s*/, '');
const pattern = (title: string) => new RegExp('^' + title.split(/\$\{[^}]*\}|\$[A-Za-z_]\w*/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*') + '$');

/** Turns the reporter's events for one module into results, named the way the source scan names tests. */
export class JvmEventMapper {
  private readonly byName = new Map<string, TestInfo>();
  private readonly dynamic: { test: TestInfo; patterns: RegExp[] }[] = [];
  private readonly lines: ScenarioLines;
  private readonly reported = new Set<TestInfo>();
  private readonly broken: Event[] = [];
  readonly results: TestResult[] = [];
  readonly messages: string[] = [];

  constructor(private readonly project: JvmProject, private readonly info: Known, private readonly tests: readonly TestInfo[], private readonly selected: boolean) {
    this.lines = new ScenarioLines(tests);
    for (const t of tests) {
      if (t.bdd) continue;
      this.byName.set(JSON.stringify([binaryName(t, this.isKotest(t) ? 1 : undefined), ...(this.isKotest(t) ? t.classPath.slice(1) : []), t.method]), t);
      if (this.isKotest(t) && t.parameterized) this.dynamic.push({ test: t, patterns: [...t.classPath.slice(1), t.method].map(pattern) });
    }
  }

  private isKotest(t: TestInfo): boolean { return this.info.kotest.has(classNameOf(t.namespace, t.classPath.slice(0, 1))) && !t.bdd; }

  add(e: Event): TestResult[] {
    const r = this.map(e);
    if (r) this.results.push(r);
    return r ? [r] : [];
  }

  private map(e: Event): TestResult | undefined {
    if (e.uri !== undefined) {
      const hit = this.lines.find(this.featureFile(e.uri), e.line ?? 0);
      return hit && this.result(hit.test, e, hit.name);
    }
    if (e.around) { this.broken.push(e); return undefined; }
    // Scenarios also show up as tests of the class that runs them.
    if (!e.class || this.info.runners.some(r => r.binary === e.class)) return undefined;
    const names = e.names ?? [];
    if (e.method) {
      const test = this.byName.get(JSON.stringify([e.class, e.method]));
      const name = names.length ? names.join(' › ') : e.method;
      if (test) return this.result(test, e, name);
      return this.unknown(e, e.class.split('$'), e.method, name);
    }
    const titles = names.map(plainTitle);
    const test = this.byName.get(JSON.stringify([e.class, ...titles]));
    if (test) return this.result(test, e, test.method);
    const row = this.dynamic.find(d => binaryName(d.test, 1) === e.class && d.patterns.length === titles.length && d.patterns.every((p, i) => p.test(titles[i])));
    if (row) {
      const levels = [...row.test.classPath.slice(1), row.test.method];
      return this.result(row.test, e, titles.slice(Math.max(0, levels.findIndex((l, i) => l !== titles[i]))).join(' › '));
    }
    // Kotest reports a skipped block instead of the tests in it, and everything its filter leaves out.
    if (e.outcome === 'skipped' || !titles.length) return undefined;
    return this.unknown(e, [...e.class.split('$'), ...titles.slice(0, -1)], titles[titles.length - 1], titles[titles.length - 1]);
  }

  /** A test not seen in source, for example one inherited from a base class. */
  private unknown(e: Event, names: string[], method: string, displayName: string): TestResult | undefined {
    if (this.selected && e.outcome === 'skipped') return undefined;
    const dot = names[0].lastIndexOf('.');
    const namespace = dot < 0 ? '' : names[0].slice(0, dot);
    const classPath = [names[0].slice(dot + 1), ...names.slice(1)];
    return { ...this.details(e), className: classNameOf(namespace, classPath), namespace, classPath, method, displayName };
  }

  /**
   * Adds results from the build's own XML reports, for classes the reporter saw nothing of:
   * JUnit 4 has no way to add a listener when it runs without the JUnit Platform.
   */
  addReports(since: number): TestResult[] {
    const missing = new Map<string, TestInfo[]>();
    for (const t of this.tests) if (!t.bdd && !this.reported.has(t) && !this.isKotest(t)) missing.set(binaryName(t), [...(missing.get(binaryName(t)) ?? []), t]);
    if (!missing.size) return [];
    const folder = this.project.tool === 'gradle' ? path.join(this.project.dir, 'build', 'test-results', this.project.task) : path.join(this.project.dir, 'target', 'surefire-reports');
    const added: TestResult[] = [];
    let files: string[] = [];
    try { files = fs.readdirSync(folder).filter(f => /^TEST-.*\.xml$/.test(f)).map(f => path.join(folder, f)).filter(f => fs.statSync(f).mtimeMs >= since); } catch { /* no reports */ }
    for (const file of files) {
      let suite;
      try { suite = child(parseXml(fs.readFileSync(file, 'utf8')), 'testsuite'); } catch { continue; }
      const cases = children(suite, 'testcase');
      for (const c of cases) {
        const name = c.attrs.name ?? '';
        const method = name.replace(/[[({].*$/s, '').trim();
        const test = missing.get(c.attrs.classname ?? '')?.find(t => t.method === method);
        if (!test) continue;
        const broken = child(c, 'failure') ?? child(c, 'error');
        const skipped = child(c, 'skipped');
        const type = broken?.attrs.type;
        // Output is kept per test by Maven, and per class by Gradle.
        const out = child(c, 'system-out')?.text ?? (cases.length === 1 ? child(suite, 'system-out')?.text : undefined);
        added.push(this.result(test, {
          dir: '', outcome: broken ? 'failed' : skipped ? 'skipped' : 'passed', ms: Number(c.attrs.time ?? 0) * 1000,
          message: broken ? (broken.attrs.message ?? type ?? 'Failed').replace(type ? `${type}: ` : /^$/, '') : skipped?.attrs.message, stack: broken?.text, out, err: child(c, 'system-err')?.text,
        }, name === method ? method : name.slice(method.length)));
      }
    }
    this.results.push(...added);
    return added;
  }

  /** Results for what did not report by itself: tests behind a broken setup, and scenarios the settings leave out. */
  finish(): TestResult[] {
    const added: TestResult[] = [];
    for (const e of this.broken) {
      const inside = this.tests.filter(t => !t.bdd && !this.reported.has(t) && e.class && (binaryName(t) === e.class || binaryName(t).startsWith(e.class + '$')));
      if (!inside.length && e.message) this.messages.push(`${e.class ?? this.project.name}: ${e.message}`);
      added.push(...inside.map(t => this.result(t, e, t.method)));
    }
    for (const t of this.tests) if (!this.reported.has(t) && this.info.disabled.has(`${t.className}.${t.method}`)) added.push(this.result(t, { dir: '', outcome: 'skipped', message: 'Switched off with enabled = false.' }, t.method));
    if (this.tests.some(t => t.bdd && this.reported.has(t))) {
      for (const t of this.tests) if (t.bdd && !this.reported.has(t)) added.push(this.result(t, { dir: '', outcome: 'skipped', message: 'Left out by the Cucumber settings, such as a tag filter.' }, t.method));
    }
    this.results.push(...added);
    return added;
  }

  /** The feature file a Cucumber URI names, relative to the module. */
  private featureFile(uri: string): string {
    if (uri.startsWith('file:')) {
      try { return slashes(path.relative(this.project.dir, fs.realpathSync(fileURLToPath(uri)))); } catch { return uri.replace(/^file:/, ''); }
    }
    const wanted = uri.replace(/^classpath:\/?/, '');
    const file = this.project.features.find(f => slashes(path.relative(sourceRoot(f), f)) === wanted);
    return file ? slashes(path.relative(this.project.dir, file)) : wanted;
  }

  private result(t: TestInfo, e: Event, displayName: string): TestResult {
    this.reported.add(t);
    return { ...this.details(e), className: t.className, namespace: t.namespace, classPath: t.classPath, method: t.method, displayName };
  }

  private details(e: Event) {
    const text = (s: string | undefined) => (s && s.trim() ? s.replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '') : undefined);
    return { outcome: e.outcome, durationMs: e.ms ?? 0, message: text(e.message), stackTrace: text(ownFrames(e.stack, this.project.sources, [this.project.dir, this.project.buildRoot])), stdout: text(e.out), stderr: text(e.err) };
  }
}

/**
 * The frames of a stack trace in the build's own code, with full paths so that they can be opened.
 * A trace without any keeps all its frames. `near` are folders to prefer, best first, as modules can have files of the same name.
 */
export function ownFrames(stack: string | undefined, sources: ReadonlyMap<string, string[]>, near: readonly string[] = []): string | undefined {
  if (!stack) return undefined;
  const lines = stack.split(/\r?\n/);
  const first = lines.findIndex(l => /^\s+at /.test(l));
  if (first < 0) return undefined;
  const out: string[] = [];
  let own = 0;
  for (const l of lines.slice(first)) {
    const m = /^(\s+at )(?:[^\s(]*\/)?([\w$.<>\- ]+)\(([^():]+\.(?:java|kt)):(\d+)\)/.exec(l);
    if (!m) { if (!/^\s+(at |\.\.\. )/.test(l) && l.trim()) out.push(l); continue; } // `Caused by: …`
    const distance = (f: string) => { const i = near.findIndex(d => f.startsWith(d + path.sep)); return i < 0 ? near.length : i; };
    const candidates = [...(sources.get(m[3]) ?? [])].sort((a, b) => distance(a) - distance(b));
    const folder = m[2].split('.').slice(0, -2).join('/');
    // Kotlin files need not sit in a folder named after their package.
    const file = candidates.find(c => slashes(path.dirname(c)).endsWith('/' + folder)) ?? (m[3].endsWith('.kt') && candidates.length === 1 ? candidates[0] : undefined);
    if (!file) continue;
    own++;
    out.push(`${m[1]}${m[2]}(${file}:${m[4]})`);
  }
  return own ? out.join('\n') : lines.slice(first).join('\n');
}

interface Item { project: JvmProject; context: RunContext }
/** What to run of one module: class and method patterns, or everything. */
interface Choice { everything: boolean; classes: Map<string, Set<string> | 'all'>; features: string[]; suite: boolean; kotestRoots: Set<string> }

function choose({ project, context }: Item): Choice {
  const info = known.get(project.path) ?? nothing();
  const choice: Choice = { everything: context.selectors === undefined, classes: new Map(), features: [], suite: false, kotestRoots: new Set() };
  if (choice.everything) {
    for (const c of info.classes) choice.classes.set(c, 'all');
    for (const r of info.runners) choice.classes.set(r.binary, 'all');
    return choice;
  }
  const whole = new Set(context.selectors!.flatMap(s => (s.kind === 'class' ? [s.className] : [])));
  for (const t of context.tests) {
    if (t.bdd) { choice.features.push(t.runId!); continue; }
    if (info.kotest.has(classNameOf(t.namespace, t.classPath.slice(0, 1)))) {
      choice.classes.set(binaryName(t, 1), 'all'); // the build tools cannot pick tests inside a spec
      choice.kotestRoots.add(t.classPath[1] ?? t.method);
      continue;
    }
    const binary = binaryName(t);
    const methods = choice.classes.get(binary);
    if (whole.has(t.className)) choice.classes.set(binary, 'all');
    else if (methods !== 'all') choice.classes.set(binary, (methods ?? new Set()).add(t.method));
  }
  if (choice.features.length) {
    // The runner closest to the features; its settings say where the steps are.
    const at = context.tests.find(t => t.bdd)!.namespace;
    const runner = [...info.runners].sort((a, b) => Number(at.startsWith(b.package)) - Number(at.startsWith(a.package)) || b.package.length - a.package.length)[0];
    if (runner) { choice.classes.set(runner.binary, 'all'); choice.suite = runner.kind === 'suite'; }
  }
  return choice;
}

const loose = (method: string, any: string) => method.replace(/[^\p{L}\p{N}_$]/gu, any);

export function gradleArguments(items: readonly { project: JvmProject; choice: Choice }[]): string[] {
  return items.flatMap(({ project, choice }) => [
    `${project.module}:${project.task}`,
    ...(choice.everything ? [] : [...choice.classes].flatMap(([c, methods]) => (methods === 'all' ? ['--tests', c] : [...methods].flatMap(m => ['--tests', `${c}.${loose(m, '*')}`])))),
  ]);
}

export function mavenArguments(items: readonly { project: JvmProject; choice: Choice }[]): string[] {
  const { buildRoot, siblings } = items[0].project;
  const modules = items.map(i => slashes(path.relative(buildRoot, i.project.dir))).filter(Boolean);
  // Modules that others need are built too, so without a filter their tests would run as well.
  const unfiltered = items.every(i => i.choice.everything) && items.length === siblings;
  const tests = items.flatMap(i => [...i.choice.classes].map(([c, methods]) => (methods === 'all' ? c : `${c}#${[...methods].map(m => loose(m, '?')).join('+')}`)));
  const features = items.flatMap(i => i.choice.features);
  return [
    ...(modules.length && !unfiltered ? ['-pl', modules.join(','), '-am'] : []),
    ...(unfiltered ? [] : [`-Dtest=${tests.join(',')}`, '-DfailIfNoTests=false', '-Dsurefire.failIfNoSpecifiedTests=false']),
    ...(features.length ? [`-Dcucumber.features=${features.join(',')}`] : []),
  ];
}

/** Folders where the packages of the build start, the module's own first: the debugger would otherwise open copies in build folders. */
function sourceRoots(p: JvmProject): string[] {
  const roots = [...new Set([...p.sources.values()].flat().map(sourceRoot))].filter(r => r.startsWith(p.buildRoot));
  return roots.sort((a, b) => Number(b.startsWith(p.dir + path.sep)) - Number(a.startsWith(p.dir + path.sep)));
}

/** The source behind a file the debugger names. Red Hat's Java extension copies Kotlin files to `bin`, and the debugger finds those first. */
export function sourceOf(file: string, p: Pick<JvmProject, 'dir' | 'buildRoot' | 'sources'>): string {
  const candidates = p.sources.get(path.basename(file)) ?? [];
  if (candidates.includes(file) || !file.startsWith(p.buildRoot + path.sep)) return file;
  const shared = (c: string) => { const a = c.split(path.sep).reverse(); const b = file.split(path.sep).reverse(); let n = 0; while (n < a.length && a[n] === b[n]) n++; return n; };
  const near = (c: string) => (file.startsWith(c.split(`${path.sep}src${path.sep}`)[0] + path.sep) ? 1 : 0);
  return [...candidates].sort((a, b) => near(b) - near(a) || shared(b) - shared(a))[0] ?? file;
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)); });
});

/** Lines that say why a build failed. */
const buildErrors = (lines: readonly string[]) => {
  const found = lines.filter(l => /\.(java|kts?):?\S*\d+.*\b(error|e):?\s|^e: |^\[ERROR\].*\.(java|kt):|error: /.test(l) || /^\* What went wrong:/.test(l));
  const wrong = lines.findIndex(l => /^\* What went wrong:/.test(l));
  return [...new Set([...found.filter(l => !l.startsWith('*')), ...(wrong >= 0 ? lines.slice(wrong + 1, wrong + 4) : []), ...lines.filter(l => l.startsWith('[ERROR]'))])].filter(l => l.trim()).slice(0, 5);
};

async function runBuild(items: readonly Item[]): Promise<RunOutcome[]> {
  const { project: first, context: c } = items[0];
  const chosen = items.map(i => ({ ...i, choice: choose(i) }));
  // Maven takes one list of features for the whole build, so modules with chosen scenarios go one by one.
  const groups = first.tool === 'gradle' ? [chosen] : [chosen.filter(i => !i.choice.features.length), ...chosen.filter(i => i.choice.features.length).map(i => [i])].filter(g => g.length);

  const reporter = path.join(c.resources, 'java', 'testelligent-reporter.jar');
  const report = path.join(c.resultsDir, 'report.jsonl');
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  const modules = chosen.map(i => ({
    ...i, dir: real(i.project.dir), said: [] as string[], exit: 0 as number | null, problem: undefined as string | undefined,
    mapper: new JvmEventMapper(i.project, known.get(i.project.path) ?? nothing(), i.context.tests, i.context.selectors !== undefined),
  }));
  const live = (m: (typeof modules)[number], results: TestResult[]) => { for (const r of results) m.context.onLive({ outcome: r.outcome, test: { className: r.className, method: r.method } }); };
  const tail = new ReportTail<Event>(report, e => {
    const here = modules.filter(m => m.dir === real(e.dir));
    // Two source sets of one module share its folder; the class tells them apart.
    const owner = here.find(m => known.get(m.project.path)?.classes.some(x => x === e.class)) ?? here[0];
    if (owner) live(owner, owner.mapper.add(e));
  });

  let cancelled = false;
  const started = Date.now() - 2000; // file times can be coarse
  try {
    for (const group of groups) {
      if (c.signal.aborted) { cancelled = true; break; }
      const env: Record<string, string> = { ...c.env, TESTELLIGENT_REPORT: report, TESTELLIGENT_JAR: reporter };
      const javaHome = c.settings('java.home', '').trim();
      if (javaHome) env.JAVA_HOME = javaHome;
      if (group.some(i => i.choice.suite)) env.TESTELLIGENT_CUCUMBER = 'suite';
      // Kotest's filter holds one pattern, so it only helps when everything chosen is in one block.
      const roots = new Set(group.flatMap(i => [...i.choice.kotestRoots]));
      const filter = [...roots][0]?.replace(/\$\{[^}]*\}|\$[A-Za-z_]\w*|[^\p{L}\p{N} ]/gu, '*');
      if (roots.size === 1) { env.kotest_filter_tests = `${filter}*`; env.KOTEST_FILTER_TESTS = `${filter}*`; }
      const port = c.debug ? await freePort() : undefined;
      let args: string[];
      if (first.tool === 'gradle') {
        if (port) env.TESTELLIGENT_DEBUG_PORT = String(port);
        const features = Object.fromEntries(group.filter(i => i.choice.features.length).map(i => [real(i.project.dir), i.choice.features.join(',')]));
        env.TESTELLIGENT_FEATURES = JSON.stringify(features);
        args = ['--console=plain', '--continue', '-Dorg.gradle.configuration-cache=false', '-I', path.join(c.resources, 'java', 'testelligent.init.gradle'),
          ...c.settings<string[]>('java.gradleArguments', []).filter(a => typeof a === 'string'), ...gradleArguments(group)];
      } else {
        args = ['-B', '-Dstyle.color=never', '-Dmaven.test.failure.ignore=true', `-Dmaven.test.additionalClasspath=${reporter}`, '-Dcucumber.plugin=testelligent.CucumberPlugin',
          ...(port ? [`-Dmaven.surefire.debug=-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`] : []),
          ...c.settings<string[]>('java.mavenArguments', []).filter(a => typeof a === 'string'), ...mavenArguments(group), 'test'];
      }
      const command = buildCommand(first, c.settings(first.tool === 'gradle' ? 'java.gradleCommand' : 'java.mavenCommand', '').trim());
      c.onOutput(`> ${command} ${args.join(' ')}`);
      const lines: string[] = [];
      let attached = false;
      const stop = new AbortController();
      let problem: string | undefined;
      const r = await runProcess({
        command, args, cwd: first.buildRoot, env, signal: AbortSignal.any([c.signal, stop.signal]),
        onLine: l => {
          c.onOutput(l);
          lines.push(l);
          if (!port || attached || !/Listening for transport dt_socket at address:/.test(l)) return;
          attached = true;
          void c.startDebugging({ type: 'java', request: 'attach', hostName: '127.0.0.1', port, sourcePaths: sourceRoots(first) }, { sourceFile: f => sourceOf(f, first) }).then(s => {
            if (!s.started) { problem = 'The Java debugger could not attach.'; stop.abort(); }
          });
        },
      });
      cancelled ||= c.signal.aborted;
      for (const i of group) {
        const m = modules.find(x => x.project === i.project)!;
        m.said = lines;
        m.exit = r.exitCode;
        m.problem = r.error ?? problem;
      }
    }
  } finally {
    tail.stop();
  }
  return modules.map(m => {
    if (!cancelled) live(m, [...m.mapper.addReports(started), ...m.mapper.finish()]);
    const { results, messages } = m.mapper;
    const problem = cancelled || results.length ? undefined : m.problem ?? (m.exit ? ['The build failed before any test ran.', ...buildErrors(m.said)].join('\n') : undefined);
    return { cancelled, results, messages, problem };
  });
}

export const jvmAdapter: LanguageAdapter<JvmProject> = {
  id: 'java',
  label: 'Java and Kotlin',
  watch: ['**/*.{java,kt,feature}', '**/*.{gradle,gradle.kts}', '**/pom.xml'],
  isProjectFile: isJvmProjectFile,
  isSourceFile: f => /\.(java|kt|feature)$/.test(f),
  skippedDirs,
  filesDecideProjects: true,
  debugger: { extension: 'vscjava.vscode-java-debug', name: 'Debugger for Java', needs: [{ extension: 'redhat.java', name: 'Language Support for Java' }] },

  findProjects: (root, settings) => findJvmProjects(root, settings),
  extensions: ['.java', '.kt', '.groovy', '.scala', '.feature'],
  explain: (file, checks, c) => {
    if (/\.(groovy|scala)$/.test(file)) { checks.no('Only Java and Kotlin tests are supported.'); return; }
    const p = explainJvmFile(file, checks, c.root, c.projects);
    if (!p) return;
    if (file.endsWith('.feature')) {
      if (!known.has(p.path)) scanJvmProject(p, c);
      if (!known.get(p.path)!.runners.length) { checks.no('No class of the module runs Cucumber.', 'Add one with @Suite and @IncludeEngines("cucumber"), or with @RunWith(Cucumber.class).'); return; }
      checks.yes('A class of the module runs Cucumber.');
      if (!checkFeature(file, checks, c.read)) return;
    }
    checks.project = p.path;
  },
  testsLookLike: 'methods marked @Test, @ParameterizedTest or similar, or a Kotest spec, in a class that is not abstract.',
  scan: scanJvmProject,
  run: async (project, context) => (await runBuild([{ project, context }]))[0],
  // Starting a build is slow, and two builds in one folder get in each other's way.
  runTogether: { key: p => `${p.tool} ${p.buildRoot}`, run: runBuild },
};
