import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { stackLocations } from './links';
import { caseLine, classNameOf, namespaceFile, parseRef, refToString, type CaseResult, type Ref, type TestInfo, type TestModel } from './model';
import type { RunListener, RunRequest, RunSink } from './runs';
import { caseLabel } from './tree';

/** What the Testing view asks for: run or debug a set of items. */
export type StartRun = (refs: Ref[], exclude: Ref[], debug: boolean, request: vscode.TestRunRequest, token: vscode.CancellationToken) => Promise<void>;

/**
 * Mirrors the test model into VS Code's Testing API, which gives gutter run icons,
 * the Testing view, inline failure messages and "Run Test at Cursor".
 */
export class TestingBridge implements vscode.Disposable, RunListener {
  private readonly controller: vscode.TestController;
  private readonly items = new Map<string, vscode.TestItem>();
  private syncedVersion = -1;
  private timer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly model: TestModel, startRun: StartRun, refresh: () => Promise<void>) {
    this.controller = vscode.tests.createTestController('testelligent', 'Testelligent');
    this.controller.refreshHandler = async () => { await refresh(); };
    const handler = (debug: boolean) => async (request: vscode.TestRunRequest, token: vscode.CancellationToken) => {
      const toRefs = (items: readonly vscode.TestItem[] | undefined) => (items ?? []).map(i => parseRef(i.id)).filter((r): r is Ref => !!r);
      const include = request.include ? toRefs(request.include) : [{ kind: 'all' as const }];
      await startRun(include, toRefs(request.exclude), debug, request, token);
    };
    this.controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, handler(false), true);
    this.controller.createRunProfile('Debug', vscode.TestRunProfileKind.Debug, handler(true), true);
    this.disposables.push(this.controller, model.onDidChange(() => this.schedule()));
    this.sync();
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.sync(); }, 150);
  }

  /** Rebuilds the item tree: project, namespace, class (nested classes inside), test, case. */
  sync(): void {
    if (this.syncedVersion === this.model.version) return;
    this.syncedVersion = this.model.version;
    const seen = new Set<string>();
    const item = (id: string, label: string, uri?: vscode.Uri, range?: vscode.Range): vscode.TestItem => {
      seen.add(id);
      let it = this.items.get(id);
      if (!it || (uri && it.uri?.toString() !== uri.toString()) || (!uri && it.uri)) {
        it = this.controller.createTestItem(id, label, uri);
        this.items.set(id, it);
      }
      if (it.label !== label) it.label = label;
      if (range && !it.range?.isEqual(range)) it.range = range;
      return it;
    };
    const kids = new Map<vscode.TestItem, vscode.TestItem[]>();
    const add = (parent: vscode.TestItem, c: vscode.TestItem) => { const l = kids.get(parent) ?? []; if (!l.includes(c)) l.push(c); kids.set(parent, l); };
    const roots: vscode.TestItem[] = [];
    for (const project of [...this.model.projects.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const p = item(refToString({ kind: 'project', project: project.path }), project.name, vscode.Uri.file(project.file ?? project.path));
      roots.push(p);
      for (const t of this.model.projectTests(project.path)) {
        let parent = p;
        if (t.namespace) {
          const nsFile = namespaceFile(this.model, t);
          const n = item(refToString({ kind: 'namespace', project: t.project, namespace: t.namespace }), t.namespace,
            nsFile ? vscode.Uri.file(nsFile) : undefined);
          add(p, n);
          parent = n;
        }
        t.classPath.forEach((name, i) => {
          const className = classNameOf(t.namespace, t.classPath.slice(0, i + 1));
          const loc = this.model.classLocation(t.project, className);
          const c = item(refToString({ kind: 'class', project: t.project, className }), loc?.title ?? name,
            loc && vscode.Uri.file(loc.file), loc && new vscode.Range(loc.line, loc.column, loc.line, loc.column + name.length));
          add(parent, c);
          parent = c;
        });
        const uri = t.file ? vscode.Uri.file(t.file) : undefined;
        const range = t.line !== undefined ? new vscode.Range(t.line, t.column ?? 0, t.line, (t.column ?? 0) + (t.title ?? t.method).length) : undefined;
        const ti = item(refToString({ kind: 'test', id: t.id }), t.title ?? t.method, uri, range);
        ti.tags = t.categories.map(c => new vscode.TestTag(c));
        add(parent, ti);
        const state = this.model.state(t.id);
        if (t.parameterized && state.results.length) {
          for (const r of state.results) {
            const line = caseLine(r.name, t);
            const caseRange = line !== undefined && line !== t.line ? new vscode.Range(line, 0, line, 0) : range;
            add(ti, item(refToString({ kind: 'case', id: t.id, name: r.name }), caseLabel(r.name, t), uri, caseRange));
          }
        }
      }
    }
    for (const it of this.items.values()) if (!kids.has(it) && seen.has(it.id)) it.children.replace([]);
    for (const [parent, list] of kids) parent.children.replace(list);
    this.controller.items.replace(roots);
    for (const id of [...this.items.keys()]) if (!seen.has(id)) this.items.delete(id);
  }

  begin(tests: readonly TestInfo[], request: RunRequest): RunSink {
    this.sync();
    const include = request.testRequest ? undefined : tests.map(t => this.items.get(refToString({ kind: 'test', id: t.id }))).filter((i): i is vscode.TestItem => !!i);
    const run = this.controller.createTestRun(request.testRequest ?? new vscode.TestRunRequest(include), undefined, true);
    const reported = new Map<string, string>();
    return {
      output: line => run.appendOutput(line.replace(/\r?\n/g, '\r\n') + '\r\n'),
      update: t => {
        this.sync();
        const it = this.items.get(refToString({ kind: 'test', id: t.id }));
        if (!it) return;
        const s = this.model.state(t.id);
        const key = `${s.status}|${s.finishedAt ?? ''}|${s.results.length}`;
        if (reported.get(t.id) === key) return;
        reported.set(t.id, key);
        switch (s.status) {
          case 'queued': run.enqueued(it); break;
          case 'running': run.started(it); break;
          case 'passed': run.passed(it, s.durationMs); break;
          case 'skipped': run.skipped(it); break;
          case 'failed': run.failed(it, s.results.filter(r => r.outcome === 'failed').map(r => message(r, t, this.model.projects.get(t.project)?.dir)), s.durationMs); break;
          case 'inconclusive': run.errored(it, new vscode.TestMessage(s.note ?? 'The test did not report a result.')); break;
          case 'none': if (s.note) run.errored(it, new vscode.TestMessage(s.note)); else run.skipped(it); break;
        }
        if (s.finishedAt && t.parameterized) {
          for (const r of s.results) {
            const ci = this.items.get(refToString({ kind: 'case', id: t.id, name: r.name }));
            if (!ci) continue;
            if (r.outcome === 'passed') run.passed(ci, r.durationMs);
            else if (r.outcome === 'skipped') run.skipped(ci);
            else run.failed(ci, message(r, t, this.model.projects.get(t.project)?.dir), r.durationMs);
          }
        }
      },
      end: () => run.end(),
    };
  }
}

/** A failure message placed at the deepest stack frame inside the test's own file, or at the test. */
function message(r: CaseResult, t: TestInfo, dir?: string): vscode.TestMessage {
  const text = [r.message ?? 'Failed', r.stackTrace].filter(Boolean).join('\n\n');
  const expected = /^\s*Expected:\s*(.*)$/m.exec(r.message ?? '')?.[1];
  const actual = /^\s*(?:Actual|But was|Received):\s*(.*)$/m.exec(r.message ?? '')?.[1];
  const m = expected !== undefined && actual !== undefined ? vscode.TestMessage.diff(text, expected, actual) : new vscode.TestMessage(text);
  if (t.bdd && t.file) { // a scenario fails at its line (or its example row) in the feature file
    m.location = new vscode.Location(vscode.Uri.file(t.file), new vscode.Position(caseLine(r.name, t) ?? 0, 0));
    return m;
  }
  const frames = stackLocations(r.stackTrace ?? '', dir);
  const frame = frames.find(f => f.file === t.file) ?? frames.find(f => fs.existsSync(f.file));
  if (frame) m.location = new vscode.Location(vscode.Uri.file(frame.file), new vscode.Position(Math.max(0, frame.line - 1), 0));
  else if (t.file && t.line !== undefined) m.location = new vscode.Location(vscode.Uri.file(t.file), new vscode.Position(t.line, 0));
  return m;
}
