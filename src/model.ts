/** Tests, their last results and what is running. Plain TypeScript, no VS Code. */

import { exampleFor, exampleLabel, type ExampleRow } from './bdd/gherkin';
import type { Selector } from './languages/adapter';
import { methodOf, type Outcome, type TestResult } from './results';

export type Status = 'none' | 'queued' | 'running' | 'passed' | 'failed' | 'skipped' | 'inconclusive';

/** A test as read from source. */
export interface SourceTest {
  /** Namespace or package; in languages without them, the file's path within the project. May be ''. */
  namespace: string;
  /** Class names, or titles of nested groups, from outermost to innermost. Empty for tests outside any class. */
  classPath: string[];
  /** The two above joined, see classNameOf. */
  className: string;
  method: string;
  file: string;
  /** Zero-based. */
  line: number;
  column: number;
  categories: string[];
  /** One test, many results: theories, test cases, data rows. */
  parameterized: boolean;
  title?: string;
  bdd?: { header: string[]; examples: ExampleRow[] };
  /** What the language's adapter calls the test when running it, if the names above do not say. */
  runId?: string;
}

export interface TestInfo {
  /** `<project path>|<Ns.Class>.<Method>` */
  id: string;
  project: string;
  namespace: string;
  classPath: string[];
  className: string;
  method: string;
  file?: string;
  /** Zero-based. */
  line?: number;
  column?: number;
  categories: string[];
  parameterized: boolean;
  /** Known only because a run reported it (for example a test inherited from a base class). */
  fromResults?: boolean;
  /** A readable name, such as a Gherkin scenario's title. */
  title?: string;
  /** For Gherkin scenarios: the examples of an outline, to name and locate each case. */
  bdd?: { header: string[]; examples: ExampleRow[] };
  runId?: string;
}

/** A label for one result of a test: an outline's example row, or the adapter's name without the class. */
export function caseLabel(name: string, t: TestInfo): string {
  if (t.bdd) {
    const row = exampleFor(name, t.bdd);
    if (row) return exampleLabel(t.bdd.header, row);
  }
  return name.startsWith(t.className + '.') ? name.slice(t.className.length + 1) : name;
}

/** Zero-based line of one result of a test: an outline's example row, or the test itself. */
export function caseLine(name: string, t: TestInfo): number | undefined {
  return (t.bdd && exampleFor(name, t.bdd)?.line) ?? t.line;
}

export interface CaseResult {
  /** The adapter's name for this result, e.g. `AddsMany(a: 1, b: 2, sum: 3)`. */
  name: string;
  outcome: Outcome;
  durationMs: number;
  message?: string;
  stackTrace?: string;
  stdout?: string;
  stderr?: string;
}

export interface TestState {
  status: Status;
  durationMs?: number;
  /** One entry for a plain test, one per case for parameterized tests. */
  results: CaseResult[];
  /** The source changed since this result. */
  outdated?: boolean;
  finishedAt?: number;
  /** Why a test has no result, e.g. a build failure. */
  note?: string;
}

export interface ProjectInfo {
  /** Identifies the project; usually its project file. */
  path: string;
  name: string;
  /** The adapter that runs it, e.g. `dotnet`. */
  language?: string;
  framework?: string;
  /** The Gherkin tool the project uses, if any. */
  bdd?: string;
  /** The project's folder; relative paths in its output start here. */
  dir?: string;
  /** The file to open for the project, when `path` is not one. */
  file?: string;
  /** Namespaces are files in this project, as in Python and JavaScript. */
  fileNamespaces?: boolean;
}

export interface ClassLocation { file: string; line: number; column: number; /** Shown instead of the class name, e.g. a feature's title. */ title?: string }

/** `Ns.Outer+Inner`; just the namespace for tests outside any class. */
export function classNameOf(namespace: string, classPath: readonly string[]): string {
  if (!classPath.length) return namespace;
  return (namespace ? namespace + '.' : '') + classPath.join('+');
}

/** The source file a test's namespace stands for, in languages where files take the place of namespaces. */
export function namespaceFile(model: TestModel, t: TestInfo): string | undefined {
  if (!t.file || !t.namespace || !model.projects.get(t.project)?.fileNamespaces) return undefined;
  return t.file.replace(/\\/g, '/').endsWith('/' + t.namespace) ? t.file : undefined;
}

/** A test's full name for people: `Ns.Class.Method`, `file › Class › test`, or `Feature › Scenario`. */
export function fullName(model: TestModel, t: TestInfo, last = t.title ?? t.method): string {
  if (t.title) return `${model.classLocation(t.project, t.className)?.title ?? t.className} › ${last}`;
  if (model.projects.get(t.project)?.fileNamespaces) return [t.namespace, ...t.classPath, last].filter(Boolean).join(' › ');
  return `${t.className}.${last}`;
}

export const testId = (project: string, className: string, method: string) => `${project}|${className}.${method}`;

/** Splits `Ns.Outer+Inner` into namespace and class path. */
export function splitClassName(className: string): { namespace: string; classPath: string[] } {
  const plus = className.indexOf('+');
  const outer = plus < 0 ? className : className.slice(0, plus);
  const dot = outer.lastIndexOf('.');
  const namespace = dot < 0 ? '' : outer.slice(0, dot);
  const classes = (dot < 0 ? className : className.slice(dot + 1)).split('+');
  return { namespace, classPath: classes };
}

/** References name tree nodes independently of how the tree is grouped. */
export type Ref =
  | { kind: 'project'; project: string }
  | { kind: 'namespace'; project: string; namespace: string }
  | { kind: 'class'; project: string; className: string }
  | { kind: 'test'; id: string }
  | { kind: 'case'; id: string; name: string }
  | { kind: 'category'; category: string }
  | { kind: 'all' };

export function refToString(r: Ref): string {
  switch (r.kind) {
    case 'project': return `p:${r.project}`;
    case 'namespace': return `n:${r.project}|${r.namespace}`;
    case 'class': return `c:${r.project}|${r.className}`;
    case 'test': return `t:${r.id}`;
    case 'case': return `k:${r.id}\u001f${r.name}`;
    case 'category': return `g:${r.category}`;
    case 'all': return 'all';
  }
}

export function parseRef(s: string): Ref | undefined {
  const body = s.slice(2);
  const bar = body.indexOf('|');
  switch (s.slice(0, 2)) {
    case 'p:': return { kind: 'project', project: body };
    case 'n:': return bar < 0 ? undefined : { kind: 'namespace', project: body.slice(0, bar), namespace: body.slice(bar + 1) };
    case 'c:': return bar < 0 ? undefined : { kind: 'class', project: body.slice(0, bar), className: body.slice(bar + 1) };
    case 't:': return { kind: 'test', id: body };
    case 'k:': { const z = body.indexOf('\u001f'); return z < 0 ? undefined : { kind: 'case', id: body.slice(0, z), name: body.slice(z + 1) }; }
    case 'g:': return { kind: 'category', category: body };
  }
  return s === 'all' ? { kind: 'all' } : undefined;
}

export function refMatches(r: Ref, t: TestInfo): boolean {
  switch (r.kind) {
    case 'all': return true;
    case 'project': return t.project === r.project;
    case 'namespace': return t.project === r.project && t.namespace === r.namespace;
    case 'class': return t.project === r.project && (t.className === r.className || t.className.startsWith(r.className + '+'));
    case 'test': case 'case': return t.id === r.id;
    case 'category': return r.category === '' ? t.categories.length === 0 : t.categories.includes(r.category);
  }
}

type Listener = () => void;

export class TestModel {
  readonly projects = new Map<string, ProjectInfo>();
  /** Tests per project, keyed by test id. */
  private readonly testsByProject = new Map<string, Map<string, TestInfo>>();
  readonly states = new Map<string, TestState>();
  /** Where classes are declared, keyed by `<project>|<Ns.Class>`. */
  private readonly classLocations = new Map<string, ClassLocation>();
  private listeners: Listener[] = [];
  /** Bumped on every change, so views can tell whether to redraw. */
  version = 0;

  onDidChange(l: Listener): { dispose(): void } {
    this.listeners.push(l);
    return { dispose: () => { this.listeners = this.listeners.filter(x => x !== l); } };
  }

  changed(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  allTests(): TestInfo[] {
    return [...this.testsByProject.values()].flatMap(m => [...m.values()]);
  }

  projectTests(project: string): TestInfo[] {
    return [...(this.testsByProject.get(project)?.values() ?? [])];
  }

  test(id: string): TestInfo | undefined {
    const bar = id.indexOf('|');
    return this.testsByProject.get(id.slice(0, bar))?.get(id);
  }

  state(id: string): TestState {
    return this.states.get(id) ?? { status: 'none', results: [] };
  }

  /** Replaces the tests found in a project's source. Tests known only from results are kept. */
  setProject(project: ProjectInfo, sourceTests: SourceTest[], classes: ({ className: string } & ClassLocation)[] = []): void {
    this.projects.set(project.path, project);
    for (const key of [...this.classLocations.keys()]) if (key.startsWith(project.path + '|')) this.classLocations.delete(key);
    for (const c of classes) {
      const key = `${project.path}|${c.className}`;
      if (!this.classLocations.has(key)) this.classLocations.set(key, { file: c.file, line: c.line, column: c.column, title: c.title });
    }
    const old = this.testsByProject.get(project.path);
    const next = new Map<string, TestInfo>();
    for (const s of sourceTests) {
      const id = testId(project.path, s.className, s.method);
      const existing = next.get(id);
      if (existing) { // overloads or partial classes: keep the first, merge categories
        existing.categories = [...new Set([...existing.categories, ...s.categories])];
        existing.parameterized ||= s.parameterized;
        continue;
      }
      next.set(id, {
        id, project: project.path, namespace: s.namespace, classPath: s.classPath, className: s.className, method: s.method,
        file: s.file, line: s.line, column: s.column, categories: s.categories, parameterized: s.parameterized,
        ...(s.title !== undefined ? { title: s.title } : {}), ...(s.bdd ? { bdd: s.bdd } : {}), ...(s.runId !== undefined ? { runId: s.runId } : {}),
      });
    }
    for (const [id, t] of old ?? []) if (t.fromResults && !next.has(id)) next.set(id, t);
    this.testsByProject.set(project.path, next);
    this.changed();
  }

  classLocation(project: string, className: string): ClassLocation | undefined {
    return this.classLocations.get(`${project}|${className}`);
  }

  removeProject(path: string): void {
    const tests = this.testsByProject.get(path);
    if (!tests && !this.projects.has(path)) return;
    for (const id of tests?.keys() ?? []) this.states.delete(id);
    this.testsByProject.delete(path);
    this.projects.delete(path);
    this.changed();
  }

  /** Tests that a set of references covers, in a stable order. */
  resolve(refs: readonly Ref[], exclude: readonly Ref[] = []): TestInfo[] {
    return this.allTests().filter(t => refs.some(r => refMatches(r, t)) && !exclude.some(r => r.kind !== 'case' && refMatches(r, t)));
  }

  /**
   * The smallest list of filter selectors that runs exactly the chosen tests of one project,
   * or undefined when the whole project is chosen.
   */
  selectors(project: string, chosen: readonly TestInfo[]): Selector[] | undefined {
    const all = this.projectTests(project);
    const ids = new Set(chosen.map(t => t.id));
    if (all.every(t => ids.has(t.id))) return undefined;
    const byClass = new Map<string, TestInfo[]>();
    for (const t of all) byClass.set(t.className, [...(byClass.get(t.className) ?? []), t]);
    const out: Selector[] = [];
    for (const [className, tests] of byClass) {
      const picked = tests.filter(t => ids.has(t.id));
      if (!picked.length) continue;
      if (picked.length === tests.length && !tests.some(t => t.fromResults)) out.push({ kind: 'class', className });
      else for (const t of picked) out.push({ kind: 'test', className: t.className, method: t.method, parameterized: t.parameterized });
    }
    return out;
  }

  setStatus(ids: Iterable<string>, status: Status): void {
    for (const id of ids) {
      this.live.delete(id);
      const s = this.state(id);
      this.states.set(id, { ...s, status, note: undefined });
    }
    this.changed();
  }

  /** Puts tests back to their last finished state (after a cancelled or failed run). */
  restore(ids: Iterable<string>, note?: string): void {
    for (const id of ids) {
      const s = this.state(id);
      const hadLive = this.live.delete(id);
      if (s.status !== 'queued' && s.status !== 'running' && !hadLive) continue;
      const finished = s.results.length ? aggregate(s.results) : 'none';
      this.states.set(id, { ...s, status: finished, note });
    }
    this.changed();
  }

  /** Finds the test a console line names, among the tests of one run. */
  matchLive(name: string, candidates: readonly TestInfo[]): TestInfo | undefined {
    const exact = candidates.filter(t => { const fqn = `${t.className}.${t.method}`; return name === fqn || name.startsWith(fqn + '(') || name.startsWith(fqn + ' ('); });
    if (exact.length === 1) return exact[0];
    const titled = candidates.filter(t => t.title && (name === t.title || name.startsWith(t.title + '(')));
    if (titled.length === 1) return titled[0];
    const method = methodOf(name.slice(name.lastIndexOf('.', name.search(/[( ]|$/)) + 1));
    const byMethod = candidates.filter(t => t.method === method);
    return byMethod.length === 1 ? byMethod[0] : undefined;
  }

  /** Outcomes printed while a run is still going; the final results replace them. */
  private readonly live = new Map<string, Outcome[]>();

  /** Records a result printed while the run is still going. */
  applyLive(test: TestInfo, outcome: Outcome): void {
    const s = this.state(test.id);
    if (s.status !== 'running' && s.status !== 'queued' && !this.live.has(test.id)) return;
    const outcomes = [...(this.live.get(test.id) ?? []), outcome];
    this.live.set(test.id, outcomes);
    const status: Status = outcomes.includes('failed') ? 'failed' : test.parameterized ? 'running' : aggregate(outcomes.map(o => ({ outcome: o })));
    this.states.set(test.id, { ...s, status });
    this.changed();
  }

  /**
   * Stores the results of a finished project run. Results for unknown tests add them to the tree.
   * Tests in `ran` without a result become inconclusive.
   */
  applyResults(project: string, results: readonly TestResult[], ran: readonly TestInfo[], now = Date.now()): void {
    const tests = this.testsByProject.get(project) ?? new Map<string, TestInfo>();
    this.testsByProject.set(project, tests);
    const grouped = new Map<string, CaseResult[]>();
    for (const r of results) {
      const id = testId(project, r.className, r.method);
      if (!tests.has(id)) {
        const split = r.classPath ? { namespace: r.namespace ?? '', classPath: r.classPath } : splitClassName(r.className);
        tests.set(id, {
          id, project, ...split, className: r.className, method: r.method, categories: [], parameterized: false, fromResults: true,
          ...(r.file ? { file: r.file, line: r.line } : {}),
        });
      }
      const list = grouped.get(id) ?? [];
      list.push({ name: r.displayName, outcome: r.outcome, durationMs: r.durationMs, message: r.message, stackTrace: r.stackTrace, stdout: r.stdout, stderr: r.stderr });
      grouped.set(id, list);
    }
    for (const [id, list] of grouped) {
      const t = tests.get(id)!;
      this.live.delete(id);
      // Scenarios are named by their titles; whether they have cases is known from the feature file.
      if (!t.bdd && (list.length > 1 || list[0].name !== t.method)) t.parameterized = true;
      this.states.set(id, {
        status: aggregate(list), results: list, durationMs: list.reduce((a, r) => a + r.durationMs, 0), finishedAt: now,
      });
    }
    for (const t of ran) {
      if (grouped.has(t.id)) continue;
      this.live.delete(t.id);
      this.states.set(t.id, { status: 'inconclusive', results: [], finishedAt: now, note: 'The test did not report a result.' });
    }
    this.changed();
  }

  /** Marks the results of tests in a file as outdated, as the source has changed. */
  markOutdated(file: string): void {
    let any = false;
    for (const t of this.allTests()) {
      if (t.file !== file) continue;
      const s = this.states.get(t.id);
      if (s && s.results.length && !s.outdated) { this.states.set(t.id, { ...s, outdated: true }); any = true; }
    }
    if (any) this.changed();
  }

  /** Tests whose last result failed, among the given ones. */
  failed(tests: readonly TestInfo[]): TestInfo[] {
    return tests.filter(t => this.state(t.id).status === 'failed');
  }

  /** Data to keep between sessions: results without the long parts. */
  snapshot(): Record<string, TestState> {
    const out: Record<string, TestState> = {};
    const cut = (s?: string, n = 20_000) => s && s.length > n ? s.slice(0, n) + '\n…' : s;
    for (const [id, s] of this.states) {
      if (s.status === 'none' || s.status === 'running' || s.status === 'queued') continue;
      out[id] = { ...s, results: s.results.slice(0, 200).map(r => ({ ...r, stdout: cut(r.stdout), stderr: cut(r.stderr), stackTrace: cut(r.stackTrace, 8000) })) };
    }
    return out;
  }

  load(snapshot: Record<string, TestState> | undefined): void {
    if (!snapshot) return;
    for (const [id, s] of Object.entries(snapshot)) if (s && Array.isArray(s.results)) this.states.set(id, s);
    this.changed();
  }
}

export function aggregate(results: readonly { outcome: Outcome }[]): Status {
  if (!results.length) return 'none';
  if (results.some(r => r.outcome === 'failed')) return 'failed';
  if (results.some(r => r.outcome === 'passed')) return 'passed';
  return 'skipped';
}
