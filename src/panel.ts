import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { linkify } from './links';
import { caseLine, fullName, namespaceFile, parseRef, refMatches, refToString, type Ref, type Status, type TestInfo, type TestModel } from './model';
import type { Runs } from './runs';
import { validEnvName, type EnvVar, type Sessions } from './sessions';
import { allStatuses, buildTree, caseLabel, countTests, groupByLabels, walk, type GroupBy, type StatusFilter, type ViewNode } from './tree';

export interface PanelDeps {
  extensionUri: vscode.Uri;
  model: TestModel;
  sessions: Sessions;
  runs: Runs;
  state: vscode.Memento;
  refresh: () => Promise<void>;
  /** Runs tests in a session: the active one, a new one, or the given one. */
  runInSession: (refs: Ref[], debug: boolean, sessionId?: string) => Promise<void>;
}

type Part = { text: string; file?: string; line?: number };
interface Section { title?: string; tone?: 'error' | 'muted'; lines: Part[][] }
interface Details { title: string; status: Status; duration?: number; outdated?: boolean; ref?: string; canOpen: boolean; sections: Section[]; failed?: { ref: string; label: string; message?: string }[] }

interface UiState { groupBy: GroupBy; filter: StatusFilter; search: string; envOpen: boolean; selected: Record<string, string> }

const uiKey = 'testelligent.ui';

/** The Rider-style Unit Tests window: session tabs, toolbar, test tree, output and environment variables. */
export class UnitTestsPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'testelligent.unitTests';
  private view: vscode.WebviewView | undefined;
  private ui: UiState;
  private timer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** The tree last sent, to resolve selections. */
  private lastTree: ViewNode[] = [];

  constructor(private readonly deps: PanelDeps) {
    const saved = deps.state.get<Partial<UiState>>(uiKey);
    this.ui = {
      groupBy: saved?.groupBy && saved.groupBy in groupByLabels ? saved.groupBy : 'project',
      filter: { ...allStatuses, ...saved?.filter },
      search: '',
      envOpen: saved?.envOpen ?? false,
      selected: {},
    };
    this.disposables.push(
      deps.model.onDidChange(() => this.schedule()),
      deps.sessions.onDidChange(() => this.schedule()),
      deps.runs.onDidChangeRunning(() => this.schedule(0)),
    );
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.deps.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = webviewHtml(view.webview, media, 'panel', 'Unit Tests');
    this.disposables.push(
      view.webview.onDidReceiveMessage(m => this.receive(m).catch(e => vscode.window.showErrorMessage(`Testelligent: ${(e as Error).message}`))),
      view.onDidChangeVisibility(() => { if (view.visible) this.schedule(0); }),
    );
  }

  /** Brings the panel into view. */
  async reveal(): Promise<void> {
    await vscode.commands.executeCommand(`${UnitTestsPanel.viewId}.focus`);
  }

  private schedule(delay = 80): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.post(), delay);
  }

  private saveUi(): void {
    const { groupBy, filter, envOpen } = this.ui;
    void this.deps.state.update(uiKey, { groupBy, filter, envOpen });
  }

  private get tabKey(): string { return this.deps.sessions.active?.id ?? ''; }

  /** Tests the current tab shows: all of them in Explorer, a session's in a session tab. */
  tabTests(): TestInfo[] {
    const s = this.deps.sessions.active;
    if (!s) return this.deps.model.allTests();
    const refs = s.refs.map(parseRef).filter((r): r is Ref => !!r);
    return this.deps.model.resolve(refs);
  }

  private post(): void {
    if (!this.view?.visible) return;
    const { model, sessions, runs } = this.deps;
    const tests = this.tabTests();
    const tree = buildTree(tests, model, this.ui);
    this.lastTree = tree;
    const counts = countTests(tests, model);
    const active = sessions.active;
    const selected = this.ui.selected[this.tabKey];
    const lastRun = runs.lastRun;
    let progress: { done: number; total: number } | undefined;
    if (runs.running && lastRun) {
      const done = lastRun.tests.filter(id => { const s = model.state(id).status; return s !== 'running' && s !== 'queued'; }).length;
      progress = { done, total: lastRun.tests.length };
    }
    void this.view.webview.postMessage({
      type: 'state',
      tabs: [{ id: '', name: 'Explorer', locked: false }, ...sessions.all.map(s => ({ id: s.id, name: s.name, locked: s.locked }))],
      active: active?.id ?? '',
      groupBy: this.ui.groupBy,
      groupByOptions: Object.entries(groupByLabels).map(([value, label]) => ({ value, label })),
      filter: this.ui.filter,
      search: this.ui.search,
      counts,
      tree,
      running: runs.running,
      progress,
      lastRun: lastRun?.ended ? { ms: lastRun.ended - lastRun.started, buildFailed: lastRun.buildFailed } : undefined,
      noProjects: model.projects.size === 0,
      sessionEmpty: !!active && active.refs.length === 0,
      env: { workspace: sessions.workspaceEnv, session: active ? { id: active.id, name: active.name, vars: active.env } : undefined },
      envOpen: this.ui.envOpen,
      selected,
      details: selected ? this.details(selected) : undefined,
    });
  }

  private findNode(id: string): ViewNode | undefined {
    for (const n of walk(this.lastTree)) if (n.id === id) return n;
    return undefined;
  }

  private nodeTests(n: ViewNode): TestInfo[] {
    if (n.testIds) return n.testIds.map(id => this.deps.model.test(id)).filter((t): t is TestInfo => !!t);
    const r = parseRef(n.ref);
    if (!r) return [];
    const inTab = this.tabTests();
    return inTab.filter(t => refMatches(r, t));
  }

  private details(id: string): Details | undefined {
    const n = this.findNode(id);
    if (!n) return undefined;
    const { model } = this.deps;
    // Links show paths relative to the workspace; they still open the full path.
    const short = (p: Part): Part => p.file ? { ...p, text: p.text.replace(p.file, vscode.workspace.asRelativePath(p.file, false)) } : p;
    const linesIn = (dir?: string) => (text: string | undefined): Part[][] => (text ?? '').split('\n').map(l => linkify(l, dir).map(short));
    const r = parseRef(n.ref);
    if (r?.kind === 'test' || r?.kind === 'case') {
      const t = model.test(r.id);
      if (!t) return undefined;
      const s = model.state(t.id);
      const lines = linesIn(model.projects.get(t.project)?.dir);
      const results = r.kind === 'case' ? s.results.filter(x => x.name === r.name) : s.results;
      const sections: Section[] = [];
      const many = results.length > 1;
      if (s.note && !results.length) sections.push({ tone: 'muted', lines: lines(s.note) });
      if (!results.length && !s.note) sections.push({ tone: 'muted', lines: lines(s.status === 'running' || s.status === 'queued' ? 'Running…' : 'This test has not run yet.') });
      for (const x of results) {
        const head = many ? `${caseLabel(x.name, t)} — ${x.outcome === 'skipped' ? 'ignored' : x.outcome}${x.durationMs ? `, ${formatMs(x.durationMs)}` : ''}` : undefined;
        if (head) sections.push({ title: head, lines: [] });
        if (x.message) sections.push({ tone: x.outcome === 'failed' ? 'error' : 'muted', lines: lines(x.message) });
        if (x.stackTrace) sections.push({ title: many ? undefined : 'Stack trace', lines: lines(x.stackTrace) });
        if (x.stdout) sections.push({ title: 'Output', lines: lines(x.stdout) });
        if (x.stderr) sections.push({ title: 'Error output', tone: 'error', lines: lines(x.stderr) });
        if (!many && !x.message && !x.stackTrace && !x.stdout && !x.stderr) sections.push({ tone: 'muted', lines: lines(x.outcome === 'passed' ? 'Passed, with no output.' : 'No output.') });
      }
      const title = r.kind !== 'case' ? fullName(model, t) : t.title ? `${fullName(model, t)} › ${caseLabel(r.name, t)}` : fullName(model, t, caseLabel(r.name, t).replace(/^(?=[[(])/, `${t.method} `));
      const status = r.kind === 'case' ? (results[0]?.outcome ?? 'none') as Status : s.status;
      const duration = r.kind === 'case' ? results[0]?.durationMs : s.durationMs;
      return { title, status, duration, outdated: s.outdated, ref: n.ref, canOpen: !!t.file, sections };
    }
    // A group: a summary and the failures under it.
    const tests = this.nodeTests(n);
    const counts = countTests(tests, model);
    const parts = [`${counts.total} test${counts.total === 1 ? '' : 's'}`];
    if (counts.passed) parts.push(`${counts.passed} passed`);
    if (counts.failed) parts.push(`${counts.failed} failed`);
    if (counts.skipped) parts.push(`${counts.skipped} ignored`);
    if (counts.none) parts.push(`${counts.none} not run`);
    if (counts.running) parts.push(`${counts.running} running`);
    const failed = model.failed(tests).slice(0, 200).map(t => {
      const first = model.state(t.id).results.find(x => x.outcome === 'failed');
      return { ref: refToString({ kind: 'test', id: t.id }), label: fullName(model, t), message: first?.message?.split('\n')[0] };
    });
    return { title: n.label, status: n.status, duration: n.durationMs, ref: n.ref, canOpen: n.canOpen, sections: [{ tone: 'muted', lines: [[{ text: parts.join(', ') }]] }], failed };
  }

  /** The refs to act on for a set of view nodes: outcome groups expand to their tests. */
  private refsFor(ids: string[]): Ref[] {
    const out: Ref[] = [];
    for (const id of ids) {
      const n = this.findNode(id);
      if (!n) { const r = parseRef(id); if (r) out.push(r); continue; }
      const r = parseRef(n.ref);
      if (r && r.kind !== 'case') out.push(r);
      else if (r?.kind === 'case') out.push({ kind: 'test', id: r.id });
      else if (n.testIds) out.push(...n.testIds.map(id => ({ kind: 'test' as const, id })));
    }
    return out;
  }

  private async receive(m: any): Promise<void> {
    const { sessions, runs, model } = this.deps;
    switch (m.type) {
      case 'ready': this.post(); break;
      case 'select': this.ui.selected[this.tabKey] = m.id; this.post(); break;
      case 'tab': sessions.activate(m.id || undefined); break;
      case 'closeTab': sessions.close(m.id); break;
      case 'newSession': sessions.create(undefined); break;
      case 'renameSession': {
        const s = sessions.get(m.id);
        if (!s) break;
        const name = await vscode.window.showInputBox({ prompt: 'Session name', value: s.name });
        if (name) sessions.rename(s.id, name);
        break;
      }
      case 'lock': sessions.setLocked(m.id, !!m.locked); break;
      case 'groupBy': if (m.value in groupByLabels) { this.ui.groupBy = m.value; this.saveUi(); this.post(); } break;
      case 'filter': if (m.key in this.ui.filter) { this.ui.filter = { ...this.ui.filter, [m.key]: !this.ui.filter[m.key as keyof StatusFilter] }; this.saveUi(); this.post(); } break;
      case 'showOnly': if (m.key in this.ui.filter) {
        const only = Object.entries(this.ui.filter).every(([k, v]) => v === (k === m.key));
        this.ui.filter = only ? { ...allStatuses } : { passed: false, failed: false, skipped: false, none: false, [m.key]: true };
        this.saveUi(); this.post();
      } break;
      case 'search': this.ui.search = String(m.text ?? ''); this.post(); break;
      case 'toggleEnv': this.ui.envOpen = !this.ui.envOpen; this.saveUi(); this.post(); break;
      case 'env': {
        const vars: EnvVar[] = Array.isArray(m.vars) ? m.vars : [];
        const bad = vars.find(v => v.name.trim() && !validEnvName(v.name.trim()));
        if (bad) void vscode.window.showWarningMessage(`"${bad.name}" is not a valid environment variable name.`);
        sessions.setEnv(m.scope === 'workspace' ? 'workspace' : m.scope, vars);
        break;
      }
      case 'run': {
        const refs = this.refsFor(m.ids ?? []);
        if (!refs.length) break;
        await this.deps.runInSession(refs, !!m.debug, sessions.active?.id);
        break;
      }
      case 'runAll': {
        const s = sessions.active;
        if (s) await this.deps.runInSession(s.refs.map(parseRef).filter((r): r is Ref => !!r), !!m.debug, s.id);
        else await this.deps.runInSession([{ kind: 'all' }], !!m.debug);
        break;
      }
      case 'rerunFailed': {
        const failed = model.failed(this.tabTests());
        if (!failed.length) { void vscode.window.showInformationMessage('Testelligent: no failed tests to rerun.'); break; }
        await this.deps.runInSession(failed.map(t => ({ kind: 'test' as const, id: t.id })), false, sessions.active?.id);
        break;
      }
      case 'stop': runs.stop(); break;
      case 'refresh': await this.deps.refresh(); break;
      case 'open': await this.open(m.id); break;
      case 'openLocation': await openFile(String(m.file), Number(m.line) - 1); break;
      case 'append': await this.append(m.ids ?? []); break;
      case 'removeFromSession': {
        const s = sessions.active;
        if (!s) break;
        const refs = new Set(this.refsFor(m.ids ?? []).map(refToString));
        sessions.remove(s.id, [...refs]);
        break;
      }
      case 'copy': await vscode.env.clipboard.writeText(String(m.text ?? '')); break;
      case 'showDiscovery': await vscode.commands.executeCommand('testelligent.showDiscovery'); break;
      case 'showOutput': await vscode.commands.executeCommand('testelligent.showOutput'); break;
    }
  }

  private async open(id: string): Promise<void> {
    const n = this.findNode(id);
    const r = n ? parseRef(n.ref) : parseRef(id);
    if (!r) return;
    const { model } = this.deps;
    if (r.kind === 'test' || r.kind === 'case') {
      const t = model.test(r.id);
      const line = t && (r.kind === 'case' ? caseLine(r.name, t) : t.line);
      if (t?.file) await openFile(t.file, line ?? 0, line === t.line ? t.column : 0);
    } else if (r.kind === 'class') {
      const loc = model.classLocation(r.project, r.className);
      if (loc) await openFile(loc.file, loc.line, loc.column);
    } else if (r.kind === 'project') {
      await openFile(model.projects.get(r.project)?.file ?? r.project, 0);
    } else if (r.kind === 'namespace') {
      const t = model.projectTests(r.project).find(x => x.namespace === r.namespace && x.file);
      const file = t && namespaceFile(model, t);
      if (file) await openFile(file, 0);
    }
  }

  private async append(ids: string[]): Promise<void> {
    const refs = this.refsFor(ids).map(refToString);
    if (!refs.length) return;
    const { sessions } = this.deps;
    const items: (vscode.QuickPickItem & { id?: string })[] = [
      { label: '$(add) New Session', id: undefined },
      ...sessions.all.map(s => ({ label: s.name, id: s.id, description: s.locked ? 'locked' : undefined })),
    ];
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Add to which unit test session?' });
    if (!pick) return;
    if (pick.id) { sessions.append(pick.id, refs); sessions.activate(pick.id); }
    else sessions.create(undefined, refs);
  }
}

/** The page around `media/<name>.js` and `media/<name>.css`. */
export function webviewHtml(webview: vscode.Webview, media: vscode.Uri, name: string, title: string): string {
  const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, f)).toString();
  const hasCodicons = fs.existsSync(vscode.Uri.joinPath(media, 'codicon.css').fsPath);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${hasCodicons ? `<link rel="stylesheet" href="${uri('codicon.css')}">` : ''}
<link rel="stylesheet" href="${uri(`${name}.css`)}">
<title>${title}</title></head>
<body><div id="app"></div><script nonce="${nonce}" src="${uri(`${name}.js`)}"></script></body></html>`;
}

export function formatMs(ms: number): string {
  if (ms < 1) return '< 1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const m = Math.floor(ms / 60_000);
  return `${m} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export async function openFile(file: string, line: number, column = 0): Promise<void> {
  if (!path.isAbsolute(file) || !fs.existsSync(file)) {
    void vscode.window.showWarningMessage(`Testelligent: cannot find ${file}.`);
    return;
  }
  const pos = new vscode.Position(Math.max(0, line), Math.max(0, column));
  await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(pos, pos), preview: true });
}
