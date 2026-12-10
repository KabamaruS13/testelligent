/** Builds the Unit Tests tree for the panel: grouping, filtering, counts. Plain TypeScript. */

import { caseLabel, caseLine, classNameOf, fullName, namespaceFile, refToString, type CaseResult, type Status, type TestInfo, type TestModel, type TestState } from './model';

export { caseLabel };

export type GroupBy = 'project' | 'namespace' | 'category' | 'outcome' | 'flat';

export const groupByLabels: Record<GroupBy, string> = {
  project: 'Projects and Namespaces',
  namespace: 'Namespaces',
  category: 'Categories',
  outcome: 'Outcome',
  flat: 'None (flat list)',
};

/** Which kinds of results the tree shows. */
export interface StatusFilter { passed: boolean; failed: boolean; skipped: boolean; none: boolean }
export const allStatuses: StatusFilter = { passed: true, failed: true, skipped: true, none: true };

export type NodeKind = 'project' | 'namespace' | 'class' | 'test' | 'case' | 'category' | 'outcome';

export interface ViewNode {
  /** Unique within one tree. */
  id: string;
  /** What the node stands for, the same whatever the grouping (see refToString). Empty for outcome groups. */
  ref: string;
  kind: NodeKind;
  label: string;
  /** Extra text shown greyed after the label. */
  detail?: string;
  status: Status;
  durationMs?: number;
  outdated?: boolean;
  /** Number of tests under the node (1 for a test). */
  tests: number;
  /** Test ids under the node, for groups whose ref cannot name them (outcome groups). */
  testIds?: string[];
  canOpen: boolean;
  /** A Gherkin feature (class) or scenario (test), for its icon. */
  gherkin?: boolean;
  /** A namespace that is really a source file. */
  isFile?: boolean;
  /** A namespace that is really a folder, holding feature files. */
  isFolder?: boolean;
  children?: ViewNode[];
}

export interface Counts { total: number; passed: number; failed: number; skipped: number; none: number; running: number }

/** Folds a test status into the four filter buckets. */
export function bucket(status: Status): keyof StatusFilter | 'running' {
  switch (status) {
    case 'passed': return 'passed';
    case 'failed': return 'failed';
    case 'skipped': return 'skipped';
    case 'queued': case 'running': return 'running';
    default: return 'none';
  }
}

export function countTests(tests: readonly TestInfo[], model: TestModel): Counts {
  const c: Counts = { total: tests.length, passed: 0, failed: 0, skipped: 0, none: 0, running: 0 };
  for (const t of tests) c[bucket(model.state(t.id).status)]++;
  return c;
}

/** Combines child statuses: anything running wins, then failures, then a full set of results. */
export function combine(statuses: readonly Status[]): Status {
  if (!statuses.length) return 'none';
  if (statuses.some(s => s === 'running')) return 'running';
  if (statuses.some(s => s === 'queued')) return 'queued';
  if (statuses.includes('failed')) return 'failed';
  if (statuses.includes('inconclusive')) return 'inconclusive';
  if (statuses.includes('none')) return 'none';
  if (statuses.includes('passed')) return 'passed';
  return 'skipped';
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const byLabel = (a: ViewNode, b: ViewNode) => (order(a) - order(b)) || collator.compare(a.label, b.label);
/** Groups and classes before tests, so nested classes do not hide among methods. */
const order = (n: ViewNode) => (n.kind === 'test' || n.kind === 'case' ? 1 : 0);

export function matchesSearch(t: TestInfo, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return `${t.className}.${t.method}`.toLowerCase().includes(q) || !!t.title?.toLowerCase().includes(q) || t.categories.some(c => c.toLowerCase().includes(q));
}

function visible(state: TestState, filter: StatusFilter): boolean {
  const b = bucket(state.status);
  return b === 'running' || filter[b];
}

function testNode(t: TestInfo, model: TestModel, prefix: string, label: string): ViewNode {
  const s = model.state(t.id);
  const ref = refToString({ kind: 'test', id: t.id });
  const node: ViewNode = {
    id: prefix + ref, ref, kind: 'test', label, status: s.status, durationMs: s.durationMs, outdated: s.outdated,
    tests: 1, canOpen: t.file !== undefined, gherkin: t.bdd ? true : undefined,
  };
  if (s.results.length > 1 || (t.parameterized && s.results.length)) {
    // Gherkin example rows keep the order of the feature file; other cases sort by name.
    const order = t.bdd ? (a: CaseResult, b: CaseResult) => (caseLine(a.name, t) ?? 0) - (caseLine(b.name, t) ?? 0) : (a: CaseResult, b: CaseResult) => collator.compare(a.name, b.name);
    node.children = [...s.results].sort(order).map(r => {
      const cref = refToString({ kind: 'case', id: t.id, name: r.name });
      return {
        id: prefix + cref, ref: cref, kind: 'case' as const, label: caseLabel(r.name, t), status: r.outcome as Status,
        durationMs: r.durationMs, outdated: s.outdated, tests: 1, canOpen: t.file !== undefined,
      };
    });
  }
  return node;
}

function group(kind: NodeKind, id: string, ref: string, label: string, children: ViewNode[], detail?: string): ViewNode {
  children.sort(byLabel);
  const statuses = children.map(c => c.status);
  const duration = children.reduce((a, c) => a + (c.durationMs ?? 0), 0);
  return {
    id, ref, kind, label, detail, children, status: combine(statuses), durationMs: duration || undefined,
    outdated: children.some(c => c.outdated) || undefined, tests: children.reduce((a, c) => a + c.tests, 0), canOpen: kind === 'class',
  };
}

/** Class nodes for a list of tests, nesting inner classes under their outer class. */
function classNodes(tests: TestInfo[], model: TestModel, prefix: string, qualify: boolean): ViewNode[] {
  interface Draft { className: string; project: string; label: string; tests: ViewNode[]; inner: Map<string, Draft>; gherkin?: boolean }
  const roots = new Map<string, Draft>();
  const loose: ViewNode[] = [];
  for (const t of tests) {
    if (!t.classPath.length) { // a test outside any class
      const label = t.title ?? t.method;
      loose.push(testNode(t, model, prefix, qualify && t.namespace ? `${t.namespace} › ${label}` : label));
      continue;
    }
    let level = roots;
    let draft: Draft | undefined;
    t.classPath.forEach((name, i) => {
      const className = classNameOf(t.namespace, t.classPath.slice(0, i + 1));
      const key = t.project + '|' + className;
      let d = level.get(key);
      if (!d) {
        const title = model.classLocation(t.project, className)?.title;
        const label = title ?? (i === 0 && qualify && t.namespace ? `${t.namespace}.${name}` : name);
        d = { className, project: t.project, label, tests: [], inner: new Map() };
        level.set(key, d);
      }
      draft = d;
      level = d.inner;
    });
    if (t.bdd) draft!.gherkin = true;
    draft!.tests.push(testNode(t, model, prefix, t.title ?? t.method));
  }
  const build = (d: Draft): ViewNode => {
    const ref = refToString({ kind: 'class', project: d.project, className: d.className });
    const node = group('class', prefix + ref, ref, d.label, [...d.tests, ...[...d.inner.values()].map(build)]);
    if (d.gherkin) node.gherkin = true;
    return node;
  };
  return [...roots.values()].map(build).concat(loose);
}

function namespaceNodes(tests: TestInfo[], model: TestModel, prefix: string, project?: string): ViewNode[] {
  const byNs = new Map<string, TestInfo[]>();
  for (const t of tests) byNs.set(t.namespace, [...(byNs.get(t.namespace) ?? []), t]);
  const out: ViewNode[] = [];
  for (const [ns, list] of byNs) {
    if (!ns) { out.push(...classNodes(list, model, prefix, false)); continue; }
    // Without a project level, the same namespace may span projects; it then names no single project.
    const projects = new Set(list.map(t => t.project));
    const p = project ?? (projects.size === 1 ? [...projects][0] : undefined);
    const ref = p ? refToString({ kind: 'namespace', project: p, namespace: ns }) : '';
    const node = group('namespace', `${prefix}n:${project ?? '*'}|${ns}`, ref, ns, classNodes(list, model, prefix, false));
    if (!ref) node.testIds = list.map(t => t.id);
    if (p && namespaceFile(model, list[0])) { node.isFile = true; node.canOpen = true; }
    else if (p && model.projects.get(p)?.fileNamespaces) node.isFolder = true;
    out.push(node);
  }
  return out;
}

export interface TreeOptions {
  groupBy: GroupBy;
  filter: StatusFilter;
  search: string;
}

/** Builds the tree for a set of tests. Tests hidden by the filter or search are left out, with their empty groups. */
export function buildTree(tests: readonly TestInfo[], model: TestModel, o: TreeOptions): ViewNode[] {
  const shown = tests.filter(t => visible(model.state(t.id), o.filter) && matchesSearch(t, o.search));
  let roots: ViewNode[];
  switch (o.groupBy) {
    case 'project': {
      const byProject = new Map<string, TestInfo[]>();
      for (const t of shown) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
      roots = [...byProject].map(([path, list]) => {
        const ref = refToString({ kind: 'project', project: path });
        const info = model.projects.get(path);
        return group('project', ref, ref, info?.name ?? path, namespaceNodes(list, model, '', path), info?.framework && (frameworkLabel[info.framework] ?? info.framework));
      });
      break;
    }
    case 'namespace':
      roots = namespaceNodes(shown, model, '');
      break;
    case 'category': {
      const byCat = new Map<string, TestInfo[]>();
      for (const t of shown) for (const c of t.categories.length ? t.categories : ['']) byCat.set(c, [...(byCat.get(c) ?? []), t]);
      roots = [...byCat].map(([cat, list]) => {
        const ref = refToString({ kind: 'category', category: cat });
        const n = group('category', ref, ref, cat || '(No category)', classNodes(list, model, ref + '>', true));
        return n;
      });
      break;
    }
    case 'outcome': {
      const names: Record<string, string> = { failed: 'Failed', running: 'Running', passed: 'Passed', skipped: 'Ignored', none: 'Not run' };
      const byOutcome = new Map<string, TestInfo[]>();
      for (const t of shown) { const b = bucket(model.state(t.id).status); byOutcome.set(b, [...(byOutcome.get(b) ?? []), t]); }
      roots = ['failed', 'running', 'none', 'skipped', 'passed'].filter(b => byOutcome.has(b)).map(b => {
        const list = byOutcome.get(b)!;
        const n = group('outcome', `o:${b}`, '', names[b], classNodes(list, model, `o:${b}>`, true));
        n.testIds = list.map(t => t.id);
        return n;
      });
      return roots; // keep the outcome order
    }
    case 'flat':
      roots = shown.map(t => testNode(t, model, '', fullName(model, t)));
      break;
  }
  return roots.sort(byLabel);
}

export const frameworkLabel: Record<string, string> = { xunit: 'xUnit', nunit: 'NUnit', mstest: 'MSTest', pytest: 'pytest', unittest: 'unittest', behave: 'behave', jest: 'Jest', vitest: 'Vitest', mocha: 'Mocha', playwright: 'Playwright', cucumber: 'Cucumber.js' };

/** Every node id in the tree, depth first. */
export function* walk(nodes: readonly ViewNode[]): Generator<ViewNode> {
  for (const n of nodes) { yield n; if (n.children) yield* walk(n.children); }
}
