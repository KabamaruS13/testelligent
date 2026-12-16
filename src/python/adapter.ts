import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkFeature, featureGroup, featureReader, ScenarioLines, scanFeatures, slashes } from '../bdd/features';
import { exampleResultName } from '../bdd/gherkin';
import type { ExplainContext, LanguageAdapter, RunContext, ScanContext, ScanOutput } from '../languages/adapter';
import { listed, relativeTo, type Checks } from '../languages/explain';
import { listFiles } from '../languages/files';
import { ReportTail, runProcess } from '../languages/process';
import { classNameOf, type TestInfo } from '../model';
import type { Outcome, TestResult } from '../results';
import { candidateNames, findPythonProjects, findVirtualEnvironment, isPythonProjectFile, matchesAny, pytestConfig, settingWords, skippedDirs, type PythonProject } from './projects';
import { pytestBddName, scanPython } from './scan';

/** The project's test files: those its framework would look at. */
function testFiles(p: PythonProject, projectDirs: readonly string[]): string[] {
  const files = listFiles(p.dir, n => n.endsWith('.py') && matchesAny(n, p.patterns), { skip: skippedDirs, nested: projectDirs });
  if (!p.testPaths.length) return files;
  const allowed = p.testPaths.map(t => path.resolve(p.dir, t));
  return files.filter(f => allowed.some(a => f === a || f.startsWith(a + path.sep)));
}

export function scanPythonProject(p: PythonProject, context: ScanContext): ScanOutput {
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  const feature = featureReader(context, out.notes);
  const located = new Set<string>();
  const locate = (c: ScanOutput['classes'][number]) => { if (!located.has(c.className)) { located.add(c.className); out.classes.push(c); } };

  if (p.framework === 'behave') return scanFeatures(p.dir, listFiles(p.featuresDir!, n => n.endsWith('.feature'), { skip: skippedDirs }), context);

  for (const file of testFiles(p, context.projectDirs)) {
    let text: string;
    try { text = context.read(file); } catch (e) { out.notes.push(`Could not read ${file}: ${(e as Error).message}`); continue; }
    const scan = scanPython(text, p.framework === 'unittest');
    const namespace = slashes(path.relative(p.dir, file));
    const base = p.featuresBase ? path.resolve(p.dir, p.featuresBase) : path.dirname(file);
    const bound = new Map(scan.bdd.bound.map(b => [b.test, { file: path.resolve(base, b.feature), title: b.title }]));
    for (const c of scan.classes) locate({ className: classNameOf(namespace, c.classPath), file, line: c.line, column: c.column });
    for (const t of scan.tests) {
      const runId = [namespace, ...t.classPath, t.name].join('::');
      const b = !t.classPath.length ? bound.get(t.name) : undefined;
      const f = b && feature(b.file);
      const s = f?.scenarios.find(x => x.title === b!.title);
      if (f && s) {
        const g = featureGroup(p.dir, b!.file, f);
        locate(g.location);
        out.tests.push(g.test(s, t.name, runId));
        continue;
      }
      out.tests.push({
        namespace, classPath: t.classPath, className: classNameOf(namespace, t.classPath), method: t.name, file, line: t.line, column: t.column,
        categories: t.marks, parameterized: t.parameterized, runId,
      });
    }
    // `scenarios()` makes a test for every scenario that is not bound by hand, and avoids names already taken.
    const taken = new Set(scan.tests.filter(t => !t.classPath.length).map(t => t.name));
    const byHand = new Set([...bound.values()].map(b => `${b.file}\n${b.title}`));
    for (const paths of scan.bdd.scenarios) {
      const files = paths.map(x => path.resolve(base, x)).flatMap(x => {
        try { return fs.statSync(x).isDirectory() ? listFiles(x, n => n.endsWith('.feature'), { skip: skippedDirs }) : [x]; } catch { return []; }
      });
      for (const featureFile of files) {
        const f = feature(featureFile);
        if (!f) continue;
        const g = featureGroup(p.dir, featureFile, f);
        locate(g.location);
        for (const s of f.scenarios) {
          if (byHand.has(`${featureFile}\n${s.title}`)) continue;
          const wanted = pytestBddName(s.title);
          let name = wanted;
          for (let i = 1; taken.has(name); i++) name = `${wanted}_${i}`;
          taken.add(name);
          out.tests.push(g.test(s, name, `${namespace}::${name}`));
        }
      }
    }
  }
  return out;
}

/** One line from a reporter in resources/python. */
interface Event {
  path: string;
  classes?: string[];
  name?: string;
  /** The test's name with its parameters. */
  case?: string;
  /** behave: one-based line of the scenario or example row. */
  line?: number;
  outcome?: Outcome;
  ms?: number;
  message?: string;
  stack?: string;
  out?: string;
  err?: string;
  /** A file that could not be loaded. */
  error?: string;
  skipped?: boolean;
}

const runIdOf = (t: TestInfo) => t.runId ?? [t.namespace, ...t.classPath, t.method].join('::');

/** Turns reporter events into results, named the way the source scan names tests. */
export class EventMapper {
  private readonly byId = new Map<string, TestInfo>();
  private readonly lines: ScenarioLines;
  readonly results: TestResult[] = [];
  readonly messages: string[] = [];
  private readonly reported = new Set<TestInfo>();

  constructor(private readonly project: PythonProject, private readonly tests: readonly TestInfo[]) {
    for (const t of tests) this.byId.set(runIdOf(t), t);
    this.lines = new ScenarioLines(project.framework === 'behave' ? tests : []);
  }

  add(e: Event): TestResult[] {
    const added = this.map(e);
    this.results.push(...added);
    return added;
  }

  private map(e: Event): TestResult[] {
    if (e.error !== undefined) {
      const stuck = this.tests.filter(t => runIdOf(t).startsWith(e.path + '::') && !this.reported.has(t));
      if (!stuck.length) this.messages.push(`${e.path || 'Collection'}: ${e.error}`);
      const message = e.skipped ? e.error : `${e.path} could not be loaded.`;
      return stuck.map(t => this.result(t, { ...e, outcome: e.skipped ? 'skipped' : 'failed', message, stack: e.skipped ? undefined : e.error }, t.method));
    }
    if (this.project.framework === 'behave') {
      const hit = this.lines.find(e.path, e.line ?? 0);
      // Without a hit, it is a scenario outside the selection, which behave reports as skipped.
      return hit ? [this.result(hit.test, e, hit.name)] : [];
    }
    const classes = e.classes ?? [];
    const name = e.name ?? '';
    const test = this.byId.get([e.path, ...classes, name].join('::'));
    const given = e.case ?? name;
    if (test) {
      const parameters = given.startsWith(name + '[') ? given.slice(name.length + 1, -1) : undefined;
      const row = parameters === undefined ? undefined : test.bdd?.examples.find(x => x.values.join('-') === parameters);
      return [this.result(test, e, row ? exampleResultName(test.title ?? name, row) : given)];
    }
    return [{
      ...this.details(e), className: classNameOf(e.path, classes), namespace: e.path, classPath: classes, method: name, displayName: given,
      file: path.join(this.project.dir, ...e.path.split('/')),
    }];
  }

  private result(t: TestInfo, e: Event, displayName: string): TestResult {
    this.reported.add(t);
    return { ...this.details(e), className: t.className, namespace: t.namespace, classPath: t.classPath, method: t.method, displayName };
  }

  private details(e: Event) {
    const text = (s: string | undefined) => (s && s.trim() ? s.replace(/\s+$/, '') : undefined);
    return { outcome: e.outcome ?? 'failed' as Outcome, durationMs: e.ms ?? 0, message: text(e.message), stackTrace: text(e.stack), stdout: text(e.out), stderr: text(e.err) };
  }
}

async function findPython(p: PythonProject, c: Pick<RunContext, 'settings' | 'interpreter'>): Promise<string> {
  const chosen = c.settings('python.interpreterPath', '').trim().replace(/\$\{workspaceFolder\}/g, p.root ?? p.dir).replace(/^~(?=[\\/])/, os.homedir());
  if (chosen) return /[\\/]/.test(chosen) ? path.resolve(p.root ?? p.dir, chosen) : chosen;
  return findVirtualEnvironment(p.dir, p.root) ?? await c.interpreter?.('python', p.dir) ?? (process.platform === 'win32' ? 'python' : 'python3');
}

function explain(file: string, checks: Checks, c: ExplainContext<PythonProject>): void {
  if (file.endsWith('.feature')) {
    const behave = c.projects.find(p => p.featuresDir && file.startsWith(p.featuresDir + path.sep));
    if (behave) { checks.yes(`It is in ${behave.name}'s behave features.`); if (checkFeature(file, checks, c.read)) checks.project = behave.path; return; }
    // pytest-bdd: the test files say which features they run.
    for (const p of c.projects.filter(x => x.bdd === 'pytest-bdd')) {
      let used = false;
      scanPythonProject(p, { projectDirs: c.projectDirs, read: f => { used ||= f === file; return c.read(f); } });
      if (used) { checks.yes(`A test file of ${p.name} runs it with pytest-bdd.`); if (checkFeature(file, checks, c.read)) checks.project = p.path; return; }
    }
    checks.no('Neither behave nor pytest-bdd runs it.', 'behave needs a steps folder beside or above it, with a file that imports behave. pytest-bdd needs scenarios(…) or @scenario(…) in a test file.');
    return;
  }
  const home = c.projectDirs.filter(d => file.startsWith(d + path.sep)).sort((a, b) => b.length - a.length)[0] ?? c.root;
  const project = c.projects.find(p => p.dir === home && p.framework !== 'behave');
  const name = path.basename(file);
  const pytest = pytestConfig(home);
  const own = pytest ? settingWords(pytest.text, 'python_files') : [];
  const patterns = project?.patterns ?? (own.length ? own : candidateNames);
  const decides = own.length && project?.framework !== 'unittest' ? pytest!.file : undefined;
  if (project) checks.yes(`It is in the ${project.framework} project ${project.name}.`, project.file);
  if (!matchesAny(name, patterns)) { checks.no(`Its name does not match ${listed(patterns)}${decides ? ` (python_files in ${path.basename(decides)})` : ''}.`, project?.framework === 'unittest' ? 'unittest takes only such names. Rename it.' : 'Rename it, or set python_files in pytest\'s config.', decides); return; }
  checks.yes(`Its name matches ${listed(patterns)}.`, decides);
  if (!project) { checks.no('No tests were found in it, nor in other files of its folder.', `A test file holds ${pythonAdapter.testsLookLike}`); return; }
  if (project.testPaths.length) {
    const inside = testFiles(project, c.projectDirs).includes(file);
    const where = `${listed(project.testPaths)} (testpaths in ${path.basename(pytest!.file)})`;
    if (!inside) { checks.no(`${relativeTo(home, file)} is outside ${where}.`, undefined, pytest!.file); return; }
    checks.yes(`It is inside ${where}.`, pytest!.file);
  }
  checks.project = project.path;
}

export const pythonAdapter: LanguageAdapter<PythonProject> = {
  id: 'python',
  label: 'Python',
  watch: ['**/*.{py,feature,toml,ini,cfg}'],
  isProjectFile: isPythonProjectFile,
  isSourceFile: f => /\.(py|feature)$/.test(f),
  skippedDirs,
  debugger: { extension: 'ms-python.debugpy', name: 'Python Debugger' },

  findProjects: (root, settings) => findPythonProjects(root, settings('python.framework', 'auto'), settings),
  extensions: ['.py', '.feature'],
  explain,
  testsLookLike: 'functions named test… , or methods named test… in classes named Test… or derived from unittest.TestCase.',
  scan: scanPythonProject,

  async run(p, c) {
    const python = await findPython(p, c);
    const report = path.join(c.resultsDir, 'report.jsonl');
    const ids = c.tests.map(runIdOf);
    const env: Record<string, string> = {
      ...c.env, TESTELLIGENT_REPORT: report, TESTELLIGENT_ROOT: p.dir, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8',
      PYTHONPATH: [path.join(c.resources, 'python'), c.env.PYTHONPATH ?? process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
    };
    if (c.selectors && p.framework !== 'behave') {
      env.TESTELLIGENT_SELECT = path.join(c.resultsDir, 'select.json');
      fs.writeFileSync(env.TESTELLIGENT_SELECT, JSON.stringify(ids));
    }
    const files = () => [...new Set(ids.map(i => i.slice(0, i.indexOf('::'))))];
    const extra = (key: string) => c.settings<string[]>(key, []).filter(a => typeof a === 'string');
    // What to start: a module, or our own script, with its arguments.
    let target: { module: string } | { program: string };
    let args: string[];
    if (p.framework === 'pytest') {
      target = { module: 'pytest' };
      args = ['-p', 'testelligent_pytest', '--color=no', ...extra('python.pytestArguments'), ...(c.selectors ? files() : [])];
    } else if (p.framework === 'behave') {
      target = { module: 'behave' };
      args = ['--no-color', '-f', 'testelligent_behave:TestelligentFormatter', '-o', os.devNull, '-f', 'plain', ...extra('python.behaveArguments'),
        ...(c.selectors ? ids : [slashes(path.relative(p.dir, p.featuresDir!)) || '.'])];
    } else {
      target = { program: path.join(c.resources, 'python', 'testelligent_unittest.py') };
      args = files();
    }

    const mapper = new EventMapper(p, c.tests);
    const tail = new ReportTail<Event>(report, e => {
      for (const r of mapper.add(e)) c.onLive({ outcome: r.outcome, test: { className: r.className, method: r.method } });
    });
    let cancelled = false;
    let problem: string | undefined;
    try {
      if (c.debug) {
        const session = await c.startDebugging({ type: 'debugpy', request: 'launch', ...target, args, cwd: p.dir, env, python, console: 'internalConsole', justMyCode: true });
        if (!session.started) problem = 'The Python debugger could not start.';
        else await Promise.race([session.ended, new Promise<void>(r => { if (c.signal.aborted) r(); else c.signal.addEventListener('abort', () => r(), { once: true }); })]);
        cancelled = c.signal.aborted;
      } else {
        const start = 'module' in target ? ['-m', target.module] : [target.program];
        c.onOutput(`> ${python} ${[...start, ...args].join(' ')}`);
        const r = await runProcess({
          command: python, args: [...start, ...args], cwd: p.dir, env, signal: c.signal,
          onLine: l => {
            c.onOutput(l);
            const missing = /No module named '?(pytest|behave)'?$/.exec(l)?.[1];
            if (missing) problem = `${missing} is not installed for ${python}. Install it there, or set testelligent.python.interpreterPath to the Python that has it.`;
          },
        });
        cancelled = r.cancelled;
        problem ??= r.error;
      }
    } finally {
      tail.stop();
    }
    if (problem && !mapper.results.length && !cancelled) throw new Error(problem);
    return { cancelled, results: mapper.results, messages: mapper.messages };
  },
};
