import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildFilter } from './dotnet/filter';
import { buildProject, runProject } from './dotnet/runner';
import type { Ref, TestInfo, TestModel } from './model';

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

export interface RunSettings {
  dotnet: string;
  build: boolean;
  parallelProjects: number;
  extraArgs: string[];
}

export function readSettings(): RunSettings {
  const c = vscode.workspace.getConfiguration('testelligent');
  return {
    dotnet: c.get<string>('dotnetPath')?.trim() || 'dotnet',
    build: c.get<boolean>('buildBeforeRun', true),
    parallelProjects: Math.max(1, c.get<number>('parallelProjects', 4)),
    extraArgs: c.get<string[]>('extraTestArguments', []).filter(a => typeof a === 'string'),
  };
}

const csharpExtension = 'ms-dotnettools.csharp';

/** Runs and debugs tests, one run at a time. */
export class Runs implements vscode.Disposable {
  private current: { abort: AbortController; done: Promise<void> } | undefined;
  private readonly emitter = new vscode.EventEmitter<boolean>();
  /** Fires true when a run starts and false when it ends. */
  readonly onDidChangeRunning = this.emitter.event;
  listener: RunListener | undefined;
  /** Time the last run ended and how long it took, for the panel's summary. */
  lastRun: { started: number; ended?: number; tests: string[]; buildFailed?: string[] } | undefined;

  constructor(private readonly model: TestModel, private readonly log: vscode.OutputChannel) {}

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
    if (request.debug && !vscode.extensions.getExtension(csharpExtension)) {
      const pick = await vscode.window.showErrorMessage('Debugging .NET tests needs Microsoft\'s C# extension, which provides the .NET debugger.', 'Show C# Extension');
      if (pick) await vscode.commands.executeCommand('workbench.extensions.search', `@id:${csharpExtension}`);
      return;
    }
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

  private async execute(tests: TestInfo[], request: RunRequest, signal: AbortSignal): Promise<void> {
    const settings = readSettings();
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
      if (settings.build) {
        for (const project of projects) {
          if (signal.aborted) break;
          const name = this.model.projects.get(project)?.name ?? path.basename(project);
          out(`Building ${name}…`);
          const b = await buildProject({ dotnet: settings.dotnet, project, env: request.env, signal, onOutput: l => this.log.appendLine(l) });
          if (b.cancelled) break;
          if (b.exitCode !== 0) {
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

      const queue = [...runnable];
      const worker = async () => {
        for (let project = queue.shift(); project && !signal.aborted; project = queue.shift()) {
          await this.runOne(project, byProject.get(project)!, request, settings, signal, tmp, out, update);
        }
      };
      const workers = request.debug ? 1 : Math.min(settings.parallelProjects, queue.length);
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

  private async runOne(project: string, tests: TestInfo[], request: RunRequest, settings: RunSettings, signal: AbortSignal, tmp: string,
    out: (line: string) => void, update: (t: TestInfo) => void): Promise<void> {
    const name = this.model.projects.get(project)?.name ?? path.basename(project);
    const selectors = this.model.selectors(project, tests);
    const filter = selectors ? buildFilter(selectors) : undefined;
    this.model.setStatus(tests.map(t => t.id), 'running');
    tests.forEach(update);
    out(`Testing ${name}${filter ? ` with filter ${filter}` : ''}…`);
    const resultsDir = path.join(tmp, `${name}-${Math.random().toString(36).slice(2, 8)}`);
    let debugSession: vscode.DebugSession | undefined;
    const r = await runProject({
      dotnet: settings.dotnet, project, filter, env: request.env, resultsDir, build: false, debug: request.debug,
      extraArgs: settings.extraArgs, signal,
      onOutput: line => this.log.appendLine(line),
      onLive: live => {
        const t = this.model.matchLive(live.name, tests);
        if (t) { this.model.applyLive(t, live.outcome); update(t); }
      },
      onDebugProcess: async pid => {
        out(`Attaching the debugger to test host process ${pid}…`);
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project));
        const listener = vscode.debug.onDidStartDebugSession(s => { if (s.configuration.processId === pid) debugSession = s; });
        try {
          const ok = await vscode.debug.startDebugging(folder, {
            type: 'coreclr', request: 'attach', name: `Testelligent: ${name}`, processId: pid,
          });
          if (!ok) { out('The debugger could not attach; stopping the run.'); this.stop(); }
        } finally {
          listener.dispose();
        }
      },
    });
    if (debugSession) void vscode.debug.stopDebugging(debugSession).then(undefined, () => undefined);
    for (const m of r.trx.messages) out(m);
    if (r.cancelled) {
      this.model.restore(tests.map(t => t.id));
    } else {
      this.model.applyResults(project, r.trx.results, tests);
      if (!r.trx.results.length) out(`${name}: no test results. The output above may say why.`);
    }
    // Tests the run discovered (for example inherited ones) are new to the listener too.
    const ran = new Set(tests.map(t => t.id));
    for (const t of this.model.projectTests(project)) if (ran.has(t.id) || t.fromResults) update(t);
  }
}
