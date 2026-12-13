import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';

/** Stops a process and everything it started. The process must have been started detached, except on Windows. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

/** Without terminal colors, which some tools print even into a pipe. */
// eslint-disable-next-line no-control-regex
export const plain = (line: string) => line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

export interface ProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  signal?: AbortSignal;
  onLine?(line: string): void;
}

/** Runs a command to its end, passing on its output line by line. A missing command gives exit code null and an error. */
export function runProcess(o: ProcessOptions): Promise<{ exitCode: number | null; cancelled: boolean; error?: string }> {
  return new Promise(resolve => {
    const child = spawn(o.command, o.args, { cwd: o.cwd, env: { ...process.env, ...o.env }, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let cancelled = false;
    let done = false;
    const onAbort = () => { cancelled = true; killTree(child); };
    if (o.signal?.aborted) onAbort();
    o.signal?.addEventListener('abort', onAbort);
    const rests: (() => void)[] = [];
    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const lines = (rest + chunk).split(/\r?\n/);
        rest = lines.pop()!;
        for (const l of lines) o.onLine?.(plain(l));
      });
      rests.push(() => { if (rest) o.onLine?.(plain(rest)); });
    }
    const finish = (exitCode: number | null, error?: string) => {
      if (done) return;
      done = true;
      for (const r of rests) r();
      o.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, cancelled, error });
    };
    child.on('error', e => finish(null, `Could not start ${o.command}: ${e.message}`));
    child.on('close', code => finish(code));
  });
}

/** Reads a file of JSON lines while another process appends to it. */
export class ReportTail<T> {
  private offset = 0;
  private rest = '';
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly file: string, private readonly onEvent: (event: T) => void, everyMs = 100) {
    this.timer = setInterval(() => this.read(), everyMs);
  }

  /** Reads what is left and stops watching. */
  stop(): void {
    clearInterval(this.timer);
    this.read();
  }

  private read(): void {
    let fd: number;
    try { fd = fs.openSync(this.file, 'r'); } catch { return; } // nothing reported yet
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= this.offset) return;
      const buffer = Buffer.alloc(size - this.offset);
      const n = fs.readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset += n;
      // Reporters write ASCII only, so a read never ends inside a character.
      const lines = (this.rest + buffer.toString('utf8', 0, n)).split('\n');
      this.rest = lines.pop()!;
      for (const l of lines) {
        if (!l.trim()) continue;
        let event: T;
        try { event = JSON.parse(l) as T; } catch { continue; }
        this.onEvent(event);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}
