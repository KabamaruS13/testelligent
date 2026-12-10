import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LiveResult } from '../results';
import { isBuildError, parseDebugProcessId, parseLiveLine } from './console';
import { parseTrx, type TrxRun } from './trx';

export interface RunOptions {
  dotnet: string;
  project: string;
  filter?: string;
  env: Record<string, string>;
  /** A fresh folder for this project's result files. */
  resultsDir: string;
  build: boolean;
  debug: boolean;
  extraArgs?: string[];
  onOutput?: (line: string) => void;
  onLive?: (result: LiveResult) => void;
  /** Called when the test host waits for a debugger; resolve once it is attached. */
  onDebugProcess?: (pid: number) => Promise<void> | void;
  signal?: AbortSignal;
}

export interface RunOutcome {
  exitCode: number | null;
  cancelled: boolean;
  trx: TrxRun;
  buildErrors: string[];
}

export function testArgs(o: Pick<RunOptions, 'project' | 'filter' | 'resultsDir' | 'build' | 'extraArgs'>): string[] {
  const args = ['test', o.project, '--logger', 'trx', '--logger', 'console;verbosity=detailed', '--results-directory', o.resultsDir];
  if (!o.build) args.push('--no-build');
  if (o.filter) args.push('--filter', o.filter);
  if (o.extraArgs?.length) args.push(...o.extraArgs);
  return args;
}

/** Stops a process and everything it started (dotnet test starts a separate test host). */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

/** Runs `dotnet test` for one project and reads its TRX files. */
export function runProject(o: RunOptions): Promise<RunOutcome> {
  fs.mkdirSync(o.resultsDir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_UI_LANGUAGE: 'en', VSTEST_CONSOLE_LOCALE: '1033', ...o.env };
  // The test host waits for a debugger; VSTEST_DEBUG_NOBP stops it from also pausing in its own code once attached.
  if (o.debug) { env.VSTEST_HOST_DEBUG = '1'; env.VSTEST_DEBUG_NOBP = '1'; }
  else { delete env.VSTEST_HOST_DEBUG; delete env.VSTEST_DEBUG_NOBP; }
  const child = spawn(o.dotnet, testArgs(o), {
    cwd: path.dirname(o.project), env, detached: process.platform !== 'win32', windowsHide: true,
  });
  const buildErrors: string[] = [];
  let cancelled = false;
  const onAbort = () => { cancelled = true; killTree(child); };
  if (o.signal?.aborted) onAbort();
  o.signal?.addEventListener('abort', onAbort);

  let debugHandled = false;
  const handleLine = (line: string) => {
    o.onOutput?.(line);
    if (isBuildError(line)) buildErrors.push(line.trim());
    const live = parseLiveLine(line);
    if (live) o.onLive?.(live);
    if (o.debug && !debugHandled) {
      const pid = parseDebugProcessId(line);
      if (pid !== undefined) { debugHandled = true; void Promise.resolve(o.onDebugProcess?.(pid)).catch(() => undefined); }
    }
  };
  const reader = () => {
    let rest = '';
    return {
      push(chunk: Buffer) {
        rest += chunk.toString('utf8');
        const lines = rest.split(/\r?\n/);
        rest = lines.pop()!;
        for (const l of lines) handleLine(l);
      },
      end() { if (rest) handleLine(rest); rest = ''; },
    };
  };
  const out = reader();
  const err = reader();
  child.stdout!.on('data', out.push);
  child.stderr!.on('data', err.push);

  return new Promise(resolve => {
    let done = false;
    const finish = (exitCode: number | null) => {
      if (done) return;
      done = true;
      out.end(); err.end();
      o.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, cancelled, trx: readResults(o.resultsDir), buildErrors });
    };
    child.on('error', e => { o.onOutput?.(`Could not start ${o.dotnet}: ${e.message}`); finish(null); });
    child.on('close', code => finish(code));
  });
}

/** Reads and merges every TRX file in a folder. */
export function readResults(dir: string): TrxRun {
  const merged: TrxRun = { results: [], messages: [] };
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.trx')).sort(); } catch { /* no results */ }
  for (const f of files) {
    try {
      const run = parseTrx(fs.readFileSync(path.join(dir, f), 'utf8'));
      merged.results.push(...run.results);
      merged.messages.push(...run.messages);
    } catch (e) {
      merged.messages.push(`Could not read ${f}: ${(e as Error).message}`);
    }
  }
  return merged;
}

/** Runs `dotnet build` for a project; resolves with the exit code and error lines. */
export function buildProject(o: { dotnet: string; project: string; env: Record<string, string>; onOutput?: (line: string) => void; signal?: AbortSignal }): Promise<{ exitCode: number | null; errors: string[]; cancelled: boolean }> {
  const child = spawn(o.dotnet, ['build', o.project, '-nologo', '-v', 'q', '-clp:NoSummary'], {
    cwd: path.dirname(o.project), env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_UI_LANGUAGE: 'en', ...o.env },
    detached: process.platform !== 'win32', windowsHide: true,
  });
  const errors: string[] = [];
  let cancelled = false;
  const onAbort = () => { cancelled = true; killTree(child); };
  if (o.signal?.aborted) onAbort();
  o.signal?.addEventListener('abort', onAbort);
  let rest = '';
  const push = (chunk: Buffer) => {
    rest += chunk.toString('utf8');
    const lines = rest.split(/\r?\n/);
    rest = lines.pop()!;
    for (const l of lines) { o.onOutput?.(l); if (isBuildError(l)) errors.push(l.trim()); }
  };
  child.stdout!.on('data', push);
  child.stderr!.on('data', push);
  return new Promise(resolve => {
    let done = false;
    const finish = (exitCode: number | null) => {
      if (done) return;
      done = true;
      if (rest) { o.onOutput?.(rest); if (isBuildError(rest)) errors.push(rest.trim()); }
      o.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, errors: [...new Set(errors)], cancelled });
    };
    child.on('error', e => { errors.push(`Could not start ${o.dotnet}: ${e.message}`); finish(null); });
    child.on('close', code => finish(code));
  });
}
