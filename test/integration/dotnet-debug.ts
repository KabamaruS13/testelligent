import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { activate } from '../../src/extension';

type Api = ReturnType<typeof activate>;

async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 120_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Debugs tests through Testelligent with Microsoft's C# debugger and checks that breakpoints are hit. */
export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const errors: string[] = [];
  (vscode.window as any).showErrorMessage = async (m: string) => { errors.push(m); return undefined; };
  const extension = vscode.extensions.all.find(e => e.packageJSON.name === 'testelligent-test-manager')!;
  const { model, runs, discovery } = await extension.activate() as Api;
  await discovery.ready;
  assert.ok(vscode.extensions.getExtension('ms-dotnettools.csharp'), 'the C# extension is present');

  // Watch the debug adapter: record where it stops, then let the test continue.
  const stops: { file: string; line: number }[] = [];
  vscode.debug.registerDebugAdapterTrackerFactory('coreclr', {
    createDebugAdapterTracker: session => ({
      onDidSendMessage: async (m: any) => {
        if (m.type !== 'event' || m.event !== 'stopped' || m.body?.reason !== 'breakpoint') return;
        const threadId = m.body.threadId;
        const trace = await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 });
        const frame = trace.stackFrames[0];
        stops.push({ file: frame.source?.path ?? '', line: frame.line });
        await session.customRequest('continue', { threadId });
      },
    }),
  });

  const step = async (name: string, body: () => Promise<void>) => {
    const started = Date.now();
    await body();
    assert.deepEqual(errors, [], name);
    console.log(`  ✔ ${name} (${Date.now() - started} ms)`);
  };
  const debugTest = async (proj: string, className: string, method: string, file: string, lineText: string) => {
    const doc = await vscode.workspace.openTextDocument(file);
    const line = doc.getText().split('\n').findIndex(l => l.includes(lineText));
    assert.ok(line >= 0, lineText);
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(doc.uri, new vscode.Position(line, 0)))]);
    stops.length = 0;
    const id = `${path.join(root, proj, `${proj}.csproj`)}|${className}.${method}`;
    assert.ok(model.test(id), id);
    const started = Date.now();
    await runs.run({ refs: [{ kind: 'test', id }], debug: true, env: {} });
    await until('the debug run to finish', () => !runs.running, 300_000);
    return { id, line: line + 1, started };
  };

  await step('debugs an xUnit test and stops at a breakpoint in it', async () => {
    const file = path.join(root, 'XUnitTests', 'CalculatorTests.cs');
    const r = await debugTest('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds', file, 'Assert.Equal(4, 2 + 2);');
    assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [['CalculatorTests.cs', r.line]]);
    assert.equal(model.state(r.id).status, 'passed');
    assert.ok(model.state(r.id).finishedAt! >= r.started);
  });

  await step('debugs a Reqnroll scenario and stops in its step definition', async () => {
    const file = path.join(root, 'ReqnrollNUnit', 'StepDefinitions', 'CalculatorSteps.cs');
    const r = await debugTest('ReqnrollNUnit', 'ReqnrollNUnit.Features.CalculatorFeature', 'AddTwoNumbers', file, 'public void Add()');
    assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [['CalculatorSteps.cs', r.line]]);
    assert.equal(model.state(r.id).status, 'passed');
  });

  await step('no debug session is left running', async () => {
    await until('debug sessions to end', () => !vscode.debug.activeDebugSession, 30_000);
  });
}
