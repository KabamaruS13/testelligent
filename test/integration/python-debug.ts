import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs a test of each Python framework with Microsoft's Python Debugger. */
export async function run(): Promise<void> {
  const { model, runs, root, step, finished, errors } = await start();
  const stops = recordStops('debugpy');
  for (const [app, name, file, text] of [
    ['pytest_app', 'test_adds', 'pytest_app/tests/test_calculator.py', 'assert 2 + 2 == 4'],
    ['unittest_app', 'test_adds', 'unittest_app/tests/test_calculator.py', 'self.assertEqual(2 + 2, 4)'],
    ['pytest_bdd_app', 'Add two numbers', 'pytest_bdd_app/tests/test_calculator.py', 'numbers["result"] = numbers["first"] + numbers["second"]'],
    ['behave_app', 'Add two numbers', 'behave_app/features/steps/calculator_steps.py', 'context.result = context.first + context.second'],
  ]) {
    await step(`debugs ${app} and stops at the breakpoint`, async () => {
      const line = await breakAt(path.join(root, file), text);
      stops.length = 0;
      const t = model.allTests().find(x => x.project.startsWith(path.join(root, app)) && (x.title ?? x.method) === name)!;
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [[path.basename(file), line]]);
      assert.equal(model.state(t.id).status, 'passed');
    });
  }
  const first = model.allTests().find(x => x.project.startsWith(path.join(root, 'pytest_app')) && x.method === 'test_adds')!;
  await step('stopping a run ends its debug session and keeps the earlier result', async () => {
    const before = model.state(first.id).finishedAt;
    void runs.run({ refs: [{ kind: 'test', id: first.id }], debug: true, env: {} });
    await until('the debug session', () => vscode.debug.activeDebugSession);
    runs.stop();
    await finished();
    await until('the session to end', () => !vscode.debug.activeDebugSession, 30_000);
    assert.equal(model.state(first.id).finishedAt, before);
    assert.equal(model.state(first.id).status, 'passed');
  });

  await step('uses the interpreter chosen in the Python extension when none is set', async () => {
    const ours = vscode.workspace.getConfiguration('testelligent');
    const python = ours.get<string>('python.interpreterPath')!;
    await vscode.workspace.getConfiguration('python').update('defaultInterpreterPath', python, vscode.ConfigurationTarget.Global);
    await ours.update('python.interpreterPath', '', vscode.ConfigurationTarget.Global);
    const before = model.state(first.id).finishedAt!;
    await runs.run({ refs: [{ kind: 'test', id: first.id }], debug: false, env: {} });
    assert.ok(model.state(first.id).finishedAt! > before, model.state(first.id).note);
  });

  await step('says so when the interpreter cannot run the tests', async () => {
    await vscode.workspace.getConfiguration('testelligent').update('python.interpreterPath', '/nowhere/python', vscode.ConfigurationTarget.Global);
    await runs.run({ refs: [{ kind: 'test', id: first.id }], debug: false, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /could not run pytest-app: Could not start \/nowhere\/python/);
    errors.length = 0;
  });

  await step('no debug session is left running', async () => {
    await until('debug sessions to end', () => !vscode.debug.activeDebugSession, 30_000);
  });
}
