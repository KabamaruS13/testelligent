import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { activate } from '../../src/extension';

export type Api = ReturnType<typeof activate>;

export async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Starts Testelligent in the test window, with its messages caught instead of shown. */
export async function start() {
  const errors: string[] = [];
  (vscode.window as any).showErrorMessage = async (m: string) => { errors.push(m); return undefined; };
  (vscode.window as any).showInformationMessage = async () => undefined;
  const extension = vscode.extensions.all.find(e => e.packageJSON.name === 'testelligent-test-manager')!;
  const api = await extension.activate() as Api;
  await api.discovery.ready;
  const step = async (name: string, body: () => Promise<void>) => {
    const started = Date.now();
    await body();
    assert.deepEqual(errors, [], name);
    console.log(`  ✔ ${name} (${Date.now() - started} ms)`);
  };
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const finished = () => until('the run to finish', () => !api.runs.running, 180_000);
  return { ...api, root, errors, step, finished };
}

/** Opens a file with the cursor on the first line that holds some text. */
export async function openAt(file: string, text: string): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(file);
  const line = doc.getText().split('\n').findIndex(l => l.includes(text));
  assert.ok(line >= 0, `${text} in ${file}`);
  const editor = await vscode.window.showTextDocument(doc);
  editor.selection = new vscode.Selection(line, 0, line, 0);
  return editor;
}

/** Records every breakpoint the debugger stops at, then lets the program go on. `paused` runs in between. */
export function recordStops(debugType: string, paused?: () => Promise<void>): { file: string; line: number }[] {
  const stops: { file: string; line: number }[] = [];
  vscode.debug.registerDebugAdapterTrackerFactory(debugType, {
    createDebugAdapterTracker: session => ({
      onDidSendMessage: async (m: any) => {
        if (m.type !== 'event' || m.event !== 'stopped' || m.body?.reason !== 'breakpoint') return;
        const threadId = m.body.threadId;
        const trace = await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 });
        stops.push({ file: trace.stackFrames[0].source?.path ?? '', line: trace.stackFrames[0].line });
        await paused?.();
        await session.customRequest('continue', { threadId });
      },
    }),
  });
  return stops;
}

/** Puts a single breakpoint on the first line that holds some text; returns its one-based line. */
export async function breakAt(file: string, text: string): Promise<number> {
  const editor = await openAt(file, text);
  const line = editor.selection.active.line;
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(editor.document.uri, new vscode.Position(line, 0)))]);
  return line + 1;
}
