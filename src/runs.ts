import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Discovery } from './discovery';
import type { DebugHandle, DebugOptions, RunContext, Settings } from './languages/adapter';
import { testId, type Ref, type TestInfo, type TestModel } from './model';

export interface RunRequest {
  refs: Ref[];
  exclude?: Ref[];
  debug: boolean;
  /** Environment variables for the run. */
  env: Record<string, string>;
  /** The Testing API request that started the run, if any. */
  testRequest?: vscode.TestRunRequest;
}

/** Receives progress of a run, to mirror it somewhere else (VS Code's Testing view). */
export interface RunSink {
  update(test: TestInfo): void;
  output(line: string): void;
  end(): void;
}

export interface RunListener {
  begin(tests: readonly TestInfo[], request: RunRequest): RunSink | undefined;
}

export const settings: Settings = (key, fallback) => vscode.workspace.getConfiguration('testelligent').get(key, fallback);

/** The interpreter picked in Microsoft's Python extension, if that is installed. */
async function chosenInterpreter(language: string, dir: string): Promise<string | undefined> {
  if (language !== 'python') return undefined;
  try {
    const extension = vscode.extensions.getExtension('ms-python.python');
    const api = extension && (extension.isActive ? extension.exports : await extension.activate());
    const uri = vscode.Uri.file(dir);
    const found = await api?.environments?.resolveEnvironment(api.environments.getActiveEnvironmentPath(uri));
    return found?.executable?.uri?.fsPath;
  } catch {
    return undefined;
  }
}

/** Runs and debugs tests, one run at a time. */
export class Runs implements vscode.Disposable {
  private current: { abort: AbortController; done: Promise<void> } | undefined;
  private readonly emitter = new vscode.EventEmitter<boolean>();
  /** Fires true when a run starts and false when it ends. */
  readonly onDidChangeRunning = this.emitter.event;
  listener: RunListener | undefined;
  /** Time the last run ended and how long it took, for the panel's summary. */
  lastRun: { started: number; ended?: number; tests: string[]; buildFailed?: string[] } | undefined;

  constructor(private readonly model: TestModel, private readonly log: vscode.OutputChannel, private readonly discovery: Pick<Discovery, 'project'>, private readonly resources: string) {}

  private get shared() { return { settings, resources: this.resources, interpreter: chosenInterpreter }; }

  dispose(): void { this.current?.abort.abort(); this.emitter.dispose(); }

  get running(): boolean { return !!this.current; }

  stop(): void { this.current?.abort.abort(); }

  async run(request: RunRequest): Promise<void> {
    if (this.current) { this.current.abort.abort(); await this.current.done; }
    const tests = this.model.resolve(request.refs, request.exclude);
    if (!tests.length) {
      void vscode.window.showInformationMessage('Testelligent: there are no tests to run here.');
      return;
    }
    if (request.debug && !await this.debuggersReady(tests)) return;
    const abort = new AbortController();
    let finish!: () => void;
    const done = new Promise<void>(r => (finish = r));
    this.current = { abort, done };
    this.emitter.fire(true);
    try {
      await this.execute(tests, request, abort.signal);
    } finally {
      this.current = undefined;
      finish();
      this.emitter.fire(false);
    }
  }

  /** Checks that the debugger of every language in the run is installed, and offers the missing one. */
  private async debuggersReady(tests: readonly TestInfo[]): Promise<boolean> {
    for (const project of new Set(tests.map(t => t.project))) {
      const adapter = this.discovery.project(project)?.adapter;
      const needed = adapter?.debugger && [adapter.debugger, ...(adapter.debugger.needs ?? [])].find(d => !vscode.extensions.getExtension(d.extension));
      if (!needed) continue;
      const show = `Show ${needed.name} Extension`;
      const pick = await vscode.window.showErrorMessage(`Debugging ${adapter.label} tests needs the ${needed.name} extension (${needed.extension}), which ${needed.extension === adapter!.debugger!.extension ? 'provides the debugger' : `${adapter!.debugger!.name} relies on`}.`, show);
      if (pick) await vscode.commands.executeCommand('workbench.extensions.search', `@id:${needed.extension}`);
      return false;
    }
    return true;
  }

  private async execute(tests: TestInfo[], request: RunRequest, signal: AbortSignal): Promise<void> {
    const byProject = new Map<string, TestInfo[]>();
    for (const t of tests) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
    const ids = tests.map(t => t.id);
    this.model.setStatus(ids, 'queued');
    const sink = this.listener?.begin(tests, request);
    const out = (line: string) => { this.log.appendLine(line); sink?.output(line); };
    const update = (t: TestInfo) => sink?.update(t);
    tests.forEach(update);
    const started = Date.now();
    this.lastRun = { started, tests: ids };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-'));
    const failedBuilds: string[] = [];
    out(`${request.debug ? 'Debugging' : 'Running'} ${tests.length} test${tests.length === 1 ? '' : 's'} in ${byProject.size} project${byProject.size === 1 ? '' : 's'}.`);
    try {
      const projects = [...byProject.keys()];
      const runnable: string[] = [];
      if (settings('buildBeforeRun', true)) {
        for (const project of projects) {
          if (signal.aborted) break;
          const found = this.discovery.project(project);
          if (!found?.adapter.build) { runnable.push(project); continue; }
          const name = this.model.projects.get(project)?.name ?? path.basename(project);
          out(`Building ${name}…`);
          const b = await found.adapter.build(found.project, { ...this.shared, env: request.env, signal, onOutput: l => this.log.appendLine(l) });
          if (b.cancelled) break;
          if (!b.ok) {
            failedBuilds.push(name);
            for (const e of b.errors) out(e);
            out(`Build failed for ${name}.`);
            const own = byProject.get(project)!;
            this.model.restore(own.map(t => t.id), 'The build failed, so this test did not run.');
            own.forEach(update);
            continue;
          }
          runnable.push(project);
        }
      } else {
        runnable.push(...projects);
      }

      // One entry per call: single projects, or those a tool runs in one go. Debugging takes one project at a time.
      const groups = new Map<string, string[]>();
      for (const project of runnable) {
        const found = this.discovery.project(project);
        const together = request.debug ? undefined : found?.adapter.runTogether?.key(found.project);
        const key = together === undefined ? project : `${found!.adapter.id} ${together}`;
        groups.set(key, [...(groups.get(key) ?? []), project]);
      }
      const queue = [...groups.values()];
      const worker = async () => {
        for (let group = queue.shift(); group && !signal.aborted; group = queue.shift()) {
          await this.runGroup(group.map(project => ({ path: project, tests: byProject.get(project)! })), request, signal, tmp, out, update);
        }
      };
      const workers = request.debug ? 1 : Math.min(Math.max(1, settings('parallelProjects', 4)), queue.length);
      await Promise.all(Array.from({ length: workers }, worker));
    } finally {
      this.model.restore(ids);
      tests.forEach(update);
      sink?.end();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
      this.lastRun = { started, ended: Date.now(), tests: ids, buildFailed: failedBuilds.length ? failedBuilds : undefined };
      this.model.changed();
    }
    if (signal.aborted) out('Run stopped.');
    else out(`Finished in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    if (failedBuilds.length) {
      void vscode.window.showErrorMessage(`Testelligent: the build failed for ${failedBuilds.join(', ')}.`, 'Show Output').then(p => { if (p) this.log.show(true); });
    }
  }

  /** Runs projects of one language that go together, usually just one. */
  private async runGroup(group: { path: string; tests: TestInfo[] }[], request: RunRequest, signal: AbortSignal, tmp: string, out: (line: string) => void, update: (t: TestInfo) => void): Promise<void> {
    const items = group.flatMap(g => {
      const found = this.discovery.project(g.path);
      const name = this.model.projects.get(g.path)?.name ?? path.basename(g.path);
      if (!found) { out(`${name} is no longer in the workspace.`); return []; }
      return [{ ...g, ...found, name }];
    });
    if (!items.length) return;
    const names = items.map(i => i.name).join(', ');
    for (const i of items) { this.model.setStatus(i.tests.map(t => t.id), 'running'); i.tests.forEach(update); }
    out(`Testing ${names}…`);
    const sessions: vscode.DebugSession[] = [];
    const listeners: vscode.Disposable[] = [];
    const contexts = items.map((i): RunContext => {
      const resultsDir = path.join(tmp, `${i.name.replace(/[^\w.-]/g, '_')}-${Math.random().toString(36).slice(2, 8)}`);
      fs.mkdirSync(resultsDir, { recursive: true });
      return {
        tests: i.tests, selectors: this.model.selectors(i.path, i.tests), resultsDir, debug: request.debug, ...this.shared, env: request.env, signal,
        onOutput: line => this.log.appendLine(line),
        onLive: live => {
          const t = live.test ? this.model.test(testId(i.path, live.test.className, live.test.method)) : live.name ? this.model.matchLive(live.name, i.tests) : undefined;
          if (t) { this.model.applyLive(t, live.outcome); update(t); }
        },
        startDebugging: (configuration, options) => this.startDebugging(i.name, i.project.dir, configuration, options ?? {}, sessions, listeners),
      };
    });
    const problems = new Map<string, string[]>();
    const failed = (i: (typeof items)[number], problem: string) => {
      problems.set(problem, [...(problems.get(problem) ?? []), i.name]);
      this.model.restore(i.tests.map(t => t.id), problem);
    };
    try {
      const { adapter } = items[0];
      const outcomes = items.length > 1 ? await adapter.runTogether!.run(items.map((i, n) => ({ project: i.project, context: contexts[n] }))) : [await adapter.run(items[0].project, contexts[0])];
      outcomes.forEach((r, n) => {
        const i = items[n];
        for (const m of r.messages) out(m);
        if (r.cancelled) this.model.restore(i.tests.map(t => t.id));
        else if (r.problem) failed(i, r.problem);
        else {
          this.model.applyResults(i.path, r.results, i.tests);
          if (!r.results.length) out(`${i.name}: no test results. The Testelligent output may say why.`);
        }
      });
    } catch (e) {
      for (const i of items) failed(i, (e as Error).message);
    } finally {
      for (const l of listeners) l.dispose();
      for (const d of sessions) void vscode.debug.stopDebugging(d).then(undefined, () => undefined);
    }
    for (const [problem, where] of problems) {
      out(`${where.join(', ')}: ${problem}`);
      void vscode.window.showErrorMessage(`Testelligent could not run ${where.join(', ')}: ${problem}`, 'Show Output').then(p => { if (p) this.log.show(true); });
    }
    // Tests the run discovered (for example inherited ones) are new to the listener too.
    for (const i of items) {
      const ran = new Set(i.tests.map(t => t.id));
      for (const t of this.model.projectTests(i.path)) if (ran.has(t.id) || t.fromResults) update(t);
    }
  }

  private async startDebugging(name: string, dir: string, configuration: Record<string, unknown>, options: DebugOptions, sessions: vscode.DebugSession[], listeners: vscode.Disposable[]): Promise<DebugHandle> {
    // A marker in the configuration tells our session from any other that starts meanwhile.
    const marker = `testelligent-${Math.random().toString(36).slice(2)}`;
    let end!: () => void;
    const ended = new Promise<void>(r => (end = r));
    listeners.push(
      vscode.debug.onDidStartDebugSession(s => { if (s.configuration.testelligentRun === marker && !s.parentSession) sessions.push(s); }),
      vscode.debug.onDidTerminateDebugSession(s => { if (s.configuration.testelligentRun === marker && !s.parentSession) end(); }));
    const { sourceFile, onOutput } = options;
    if (sourceFile || onOutput) {
      listeners.push(vscode.debug.registerDebugAdapterTrackerFactory(String(configuration.type), {
        // Trackers see each message before VS Code does, so a corrected path is the one it shows.
        createDebugAdapterTracker: session => session.configuration.testelligentRun !== marker ? undefined : {
          onDidSendMessage: m => {
            if (onOutput && m?.type === 'event' && m.event === 'output' && m.body?.category !== 'telemetry') onOutput(String(m.body?.output ?? ''), String(m.body?.category ?? 'console'));
            if (!sourceFile) return;
            for (const frame of m?.type === 'response' && m.command === 'stackTrace' ? m.body?.stackFrames ?? [] : []) if (frame.source?.path) frame.source.path = sourceFile(frame.source.path);
          },
        },
      }));
    }
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(dir));
    const started = await vscode.debug.startDebugging(folder, { ...configuration, name: `Testelligent: ${name}`, testelligentRun: marker } as unknown as vscode.DebugConfiguration);
    if (!started) end();
    return { started, ended };
  }
}
