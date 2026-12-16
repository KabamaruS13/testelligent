import * as vscode from 'vscode';
import { Discovery } from './discovery';
import { DiscoveryPanel } from './discoveryPanel';
import { adapters } from './languages';
import { parseRef, refToString, TestModel, type Ref, type TestState } from './model';
import { UnitTestsPanel } from './panel';
import { Runs, settings } from './runs';
import { Sessions, type SessionsData } from './sessions';
import { TestingBridge } from './testing';

const sessionsKey = 'testelligent.sessions';
const resultsKey = 'testelligent.results';

/** A short name for what a run holds, used to name its session. */
export function describeRefs(refs: readonly Ref[], model: TestModel): string {
  const one = (r: Ref): string => {
    switch (r.kind) {
      case 'all': return 'All Tests';
      case 'project': return model.projects.get(r.project)?.name ?? 'Project';
      case 'namespace': return r.namespace;
      case 'class': return model.classLocation(r.project, r.className)?.title ?? r.className.slice(r.className.lastIndexOf('.') + 1).replace(/\+/g, '.');
      case 'test': case 'case': { const t = model.test(r.id); return t ? t.title ?? (t.classPath.length ? `${t.classPath.at(-1)}.${t.method}` : t.method) : 'Test'; }
      case 'category': return r.category || 'No Category';
    }
  };
  if (!refs.length) return 'Tests';
  return refs.length === 1 ? one(refs[0]) : `${one(refs[0])} and ${refs.length - 1} more`;
}

/** The tests, class or file under the cursor, as refs. */
export function refsAtCursor(model: TestModel, file: string, line: number): Ref[] {
  const tests = model.allTests().filter(t => t.file === file && t.line !== undefined).sort((a, b) => a.line! - b.line!);
  if (!tests.length) return [];
  const classes = [...new Set(tests.map(t => t.className))]
    .map(c => ({ className: c, project: tests.find(t => t.className === c)!.project, loc: model.classLocation(tests.find(t => t.className === c)!.project, c) }))
    .filter(c => c.loc && c.loc.file === file)
    .sort((a, b) => a.loc!.line - b.loc!.line);
  const test = [...tests].reverse().find(t => t.line! <= line);
  const cls = [...classes].reverse().find(c => c.loc!.line <= line);
  // The cursor is in a test method unless a class declaration comes after that test's start.
  if (test && (!cls || cls.loc!.line < test.line!)) return [{ kind: 'test', id: test.id }];
  if (cls) return [{ kind: 'class', project: cls.project, className: cls.className }];
  return tests.map(t => ({ kind: 'test' as const, id: t.id }));
}

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('Testelligent');
  const model = new TestModel();
  model.load(context.workspaceState.get<Record<string, TestState>>(resultsKey));
  const sessions = new Sessions(context.workspaceState.get<Partial<SessionsData>>(sessionsKey));
  const discovery = new Discovery(model, log, adapters, settings<string[]>('disabledLanguages', []), settings);
  const discoveryPanel = new DiscoveryPanel(context.extensionUri, discovery);
  const runs = new Runs(model, log, discovery, vscode.Uri.joinPath(context.extensionUri, 'resources').fsPath);

  let saveTimer: NodeJS.Timeout | undefined;
  const saveResults = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void context.workspaceState.update(resultsKey, model.snapshot()), 1000);
  };

  const runInSession = async (refs: Ref[], debug: boolean, sessionId?: string, testRequest?: vscode.TestRunRequest, exclude?: Ref[]) => {
    const session = sessionId ? sessions.get(sessionId) : sessions.sessionForRun(refs.map(refToString), describeRefs(refs, model));
    if (session) sessions.activate(session.id);
    if (settings('revealOnRun', true)) void panel.reveal();
    await runs.run({ refs, exclude, debug, env: sessions.envFor(session?.id), testRequest });
  };

  const panel = new UnitTestsPanel({
    extensionUri: context.extensionUri, model, sessions, runs, state: context.workspaceState,
    refresh: () => discovery.refresh(), runInSession: (refs, debug, sessionId) => runInSession(refs, debug, sessionId),
  });

  let bridge: TestingBridge | undefined;
  if (settings('testingIntegration', true)) {
    bridge = new TestingBridge(model, async (refs, exclude, debug, request, token) => {
      const sub = token.onCancellationRequested(() => runs.stop());
      try { await runInSession(refs, debug, undefined, request, exclude); } finally { sub.dispose(); }
    }, () => discovery.refresh());
    runs.listener = bridge;
  }

  const runAtCursor = async (debug: boolean) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    await discovery.ready;
    const refs = refsAtCursor(model, editor.document.uri.fsPath, editor.selection.active.line);
    if (!refs.length) {
      const file = editor.document.uri.fsPath;
      void vscode.window.showInformationMessage('Testelligent: no tests found in this file.', 'Show Why').then(p => { if (p) discoveryPanel.show(file); });
      return;
    }
    await runInSession(refs, debug);
  };

  const command = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
  context.subscriptions.push(
    log, discovery, runs, panel, discoveryPanel,
    vscode.window.registerWebviewViewProvider(UnitTestsPanel.viewId, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    model.onDidChange(saveResults),
    sessions.onDidChange(() => void context.workspaceState.update(sessionsKey, sessions.toJSON())),
    command('testelligent.showPanel', () => panel.reveal()),
    command('testelligent.runAll', () => runInSession([{ kind: 'all' }], false)),
    command('testelligent.debugAll', () => runInSession([{ kind: 'all' }], true)),
    command('testelligent.runContext', () => runAtCursor(false)),
    command('testelligent.debugContext', () => runAtCursor(true)),
    command('testelligent.rerunFailed', async () => {
      const tests = panel.tabTests();
      const failed = model.failed(tests);
      if (!failed.length) { void vscode.window.showInformationMessage('Testelligent: no failed tests to rerun.'); return; }
      await runInSession(failed.map(t => ({ kind: 'test' as const, id: t.id })), false, sessions.active?.id);
    }),
    command('testelligent.runSession', async () => {
      const s = sessions.active;
      if (!s) return runInSession([{ kind: 'all' }], false);
      await runInSession(s.refs.map(parseRef).filter((r): r is Ref => !!r), false, s.id);
    }),
    command('testelligent.stop', () => runs.stop()),
    command('testelligent.refresh', () => discovery.refresh()),
    command('testelligent.showDiscovery', () => discoveryPanel.show()),
    command('testelligent.explainFile', async (uri?: vscode.Uri) => {
      await discovery.ready;
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      discoveryPanel.show(target?.scheme === 'file' ? target.fsPath : undefined);
    }),
    command('testelligent.newSession', () => { sessions.create(undefined); return panel.reveal(); }),
    command('testelligent.showOutput', () => log.show(true)),
    runs.onDidChangeRunning(running => void vscode.commands.executeCommand('setContext', 'testelligent.running', running)),
  );
  if (bridge) context.subscriptions.push(bridge);
  return { model, sessions, runs, discovery, panel, discoveryPanel, bridge };
}

export function deactivate() {}
