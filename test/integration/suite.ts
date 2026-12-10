import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { activate } from '../../src/extension';

type Api = ReturnType<typeof activate>;

async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const errors: string[] = [];
  const infos: string[] = [];
  (vscode.window as any).showErrorMessage = async (m: string) => { errors.push(m); return undefined; };
  (vscode.window as any).showInformationMessage = async (m: string) => { infos.push(m); return undefined; };

  const extension = vscode.extensions.all.find(e => e.packageJSON.name === 'testelligent-test-manager')!;
  const { model, sessions, runs, discovery } = await extension.activate() as Api;
  const step = async (name: string, body: () => Promise<void>) => {
    const started = Date.now();
    await body();
    assert.deepEqual(errors, [], name);
    console.log(`  ✔ ${name} (${Date.now() - started} ms)`);
  };
  const project = (name: string) => path.join(root, name, `${name}.csproj`);
  const id = (proj: string, cls: string, method: string) => `${project(proj)}|${cls}.${method}`;
  const status = (proj: string, cls: string, method: string) => model.state(id(proj, cls, method)).status;
  const finished = () => until('the run to finish', () => !runs.running, 180_000);

  await step('finds the six sample projects and their tests, scenarios included', async () => {
    await discovery.ready;
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`).sort(), [
      'MSTestTests:mstest', 'NUnitTests:nunit', 'ReqnrollMSTest:mstest', 'ReqnrollNUnit:nunit', 'ReqnrollXUnit:xunit', 'XUnitTests:xunit']);
    assert.equal(model.allTests().length, 16 + 3 * 9);
    const scenario = model.test(id('ReqnrollXUnit', 'ReqnrollXUnit.Features.CalculatorFeature', 'AddTwoNumbers'))!;
    assert.equal(scenario.title, 'Add two numbers');
    assert.match(scenario.file!, /Calculator\.feature$/);
  });

  await step('every command in the manifest is registered', async () => {
    const known = new Set(await vscode.commands.getCommands());
    for (const { command } of extension.packageJSON.contributes.commands) assert.ok(known.has(command), command);
  });

  await step('shows the Unit Tests panel', async () => {
    await vscode.commands.executeCommand('testelligent.showPanel');
  });

  await step('runs all tests in a new session and records results', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    for (const p of [['XUnitTests', 'Samples.XUnit.CalculatorTests'], ['NUnitTests', 'Samples.NUnit.CalculatorTests'], ['MSTestTests', 'Samples.MSTest.CalculatorTests']]) {
      const [proj, cls] = p;
      assert.equal(status(proj, cls, 'Adds'), 'passed', `${proj} Adds`);
      assert.equal(status(proj, cls, 'Fails'), 'failed', `${proj} Fails`);
      assert.equal(status(proj, cls, 'Skipped'), 'skipped', `${proj} Skipped`);
      assert.equal(status(proj, cls, 'ReadsEnvironment'), 'failed', `${proj} has no variable yet`);
      const many = model.state(id(proj, cls, 'AddsMany'));
      assert.equal(many.status, 'failed');
      assert.equal(many.results.length, 2);
    }
    assert.equal(status('XUnitTests', 'Samples.XUnit.CalculatorTests+Nested', 'InnerPasses'), 'passed');
    assert.match(model.state(id('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds')).results[0].stdout ?? '', /adding 2 and 2/);
    assert.equal(sessions.all.length, 1);
    assert.equal(sessions.active?.name, 'All Tests');
  });

  await step('records Reqnroll scenario results, with one case per example row', async () => {
    for (const proj of ['ReqnrollXUnit', 'ReqnrollNUnit', 'ReqnrollMSTest']) {
      const cls = `${proj}.Features.CalculatorFeature`;
      assert.equal(status(proj, cls, 'AddTwoNumbers'), 'passed', proj);
      assert.equal(status(proj, cls, 'AddingGoesWrong'), 'failed', proj);
      assert.equal(status(proj, cls, 'NotReadyYet'), 'skipped', proj);
      assert.equal(model.state(id(proj, cls, 'AddAAndB')).results.length, 3, proj);
      assert.equal(status(proj, `${proj}.Features.Math.RoundingPrecisionV2Feature`, 'UnicodeCafeWithSpaces_And_Snake_Case'), 'passed', proj);
    }
    assert.ok(model.allTests().every(t => !t.fromResults), 'every result matched a known test');
  });

  await step('workspace environment variables reach the tests; rerun failed runs only failures', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const addsBefore = model.state(id('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds')).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    assert.equal(status('XUnitTests', 'Samples.XUnit.CalculatorTests', 'ReadsEnvironment'), 'passed');
    assert.equal(status('NUnitTests', 'Samples.NUnit.CalculatorTests', 'ReadsEnvironment'), 'passed');
    assert.equal(status('MSTestTests', 'Samples.MSTest.CalculatorTests', 'ReadsEnvironment'), 'passed');
    assert.equal(model.state(id('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds')).finishedAt, addsBefore, 'passed tests did not run again');
  });

  await step('session variables override workspace ones; disabled ones are left out', async () => {
    const s = sessions.active!;
    sessions.setEnv(s.id, [{ name: 'TESTELLIGENT_SAMPLE', value: 'off', enabled: true }]);
    await vscode.commands.executeCommand('testelligent.runSession');
    await finished();
    assert.equal(status('NUnitTests', 'Samples.NUnit.CalculatorTests', 'ReadsEnvironment'), 'failed');
    sessions.setEnv(s.id, [{ name: 'TESTELLIGENT_SAMPLE', value: 'off', enabled: false }]);
  });

  await step('runs the test at the cursor, reusing the unlocked session', async () => {
    const file = path.join(root, 'NUnitTests', 'CalculatorTests.cs');
    const doc = await vscode.workspace.openTextDocument(file);
    const line = doc.getText().split('\n').findIndex(l => l.includes('public void Adds()'));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(line + 3, 0, line + 3, 0);
    const before = model.state(id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Adds')).finishedAt!;
    const failsBefore = model.state(id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Fails')).finishedAt;
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.ok(model.state(id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Adds')).finishedAt! > before);
    assert.equal(model.state(id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Fails')).finishedAt, failsBefore);
    assert.equal(sessions.all.length, 1);
    assert.equal(sessions.active?.name, 'CalculatorTests.Adds');
  });

  await step('a locked session keeps its tests; the next run opens a new session', async () => {
    sessions.setLocked(sessions.active!.id, true);
    const file = path.join(root, 'XUnitTests', 'CalculatorTests.cs');
    const doc = await vscode.workspace.openTextDocument(file);
    const line = doc.getText().split('\n').findIndex(l => l.includes('public class CalculatorTests'));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(line, 5, line, 5);
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.all.length, 2);
    assert.equal(sessions.active?.name, 'CalculatorTests');
    assert.equal(sessions.all[0].name, 'CalculatorTests.Adds');
  });

  await step('runs the scenario at the cursor in a feature file', async () => {
    const file = path.join(root, 'ReqnrollNUnit', 'Features', 'Calculator.feature');
    const doc = await vscode.workspace.openTextDocument(file);
    const line = doc.getText().split('\n').findIndex(l => l.includes('| 2 | 2 | 5'));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(line, 3, line, 3);
    const outline = id('ReqnrollNUnit', 'ReqnrollNUnit.Features.CalculatorFeature', 'AddAAndB');
    const other = id('ReqnrollNUnit', 'ReqnrollNUnit.Features.CalculatorFeature', 'AddTwoNumbers');
    const before = model.state(outline).finishedAt!;
    const otherBefore = model.state(other).finishedAt;
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.ok(model.state(outline).finishedAt! > before);
    assert.equal(model.state(other).finishedAt, otherBefore);
    assert.equal(sessions.active?.name, 'Add <a> and <b>');
  });

  await step('runs through VS Code\'s Testing API', async () => {
    const t = id('MSTestTests', 'Samples.MSTest.CalculatorTests', 'Adds');
    const before = model.state(t).finishedAt!;
    await vscode.commands.executeCommand('testing.runAll');
    await until('the Testing API run to start', () => model.state(t).finishedAt! > before || runs.running);
    await finished();
    assert.ok(model.state(t).finishedAt! > before);
  });

  await step('a new test in a saved file is found, and older results there become outdated', async () => {
    const file = path.join(root, 'MSTestTests', 'CalculatorTests.cs');
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc);
    const last = doc.getText().lastIndexOf('}');
    await editor.edit(e => e.insert(doc.positionAt(last), '\n    [TestMethod]\n    public void AddedLater() => Assert.IsTrue(true);\n'));
    await doc.save();
    await until('the new test', () => model.test(id('MSTestTests', 'Samples.MSTest.CalculatorTests', 'AddedLater')));
    assert.equal(model.state(id('MSTestTests', 'Samples.MSTest.CalculatorTests', 'Adds')).outdated, true);
    assert.equal(model.state(id('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds')).outdated, undefined);
  });

  await step('a build error is reported and leaves results as they were', async () => {
    const file = path.join(root, 'XUnitTests', 'Broken.cs');
    fs.writeFileSync(file, 'namespace Samples.XUnit; public class Broken { public void M() { int x = } }');
    try {
      const t = id('XUnitTests', 'Samples.XUnit.CalculatorTests', 'Adds');
      const before = model.state(t);
      await vscode.commands.executeCommand('testelligent.runAll');
      await finished();
      assert.equal(errors.length, 1);
      assert.match(errors[0], /build failed for XUnitTests/);
      errors.length = 0;
      assert.equal(model.state(t).status, before.status);
      assert.equal(model.state(t).finishedAt, before.finishedAt);
      assert.equal(model.state(id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Adds')).status, 'passed', 'other projects still ran');
    } finally {
      fs.rmSync(file);
    }
  });

  await step('debugging without the C# extension explains what is missing', async () => {
    await vscode.commands.executeCommand('testelligent.debugAll');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /C# extension/);
    errors.length = 0;
    assert.equal(runs.running, false);
  });

  await step('stop cancels a run and restores the earlier results', async () => {
    const t = id('NUnitTests', 'Samples.NUnit.CalculatorTests', 'Adds');
    const before = model.state(t).finishedAt;
    void vscode.commands.executeCommand('testelligent.runAll');
    await until('the run to start', () => runs.running);
    await vscode.commands.executeCommand('testelligent.stop');
    await finished();
    const s = model.state(t);
    assert.ok(s.status === 'passed', s.status);
    assert.ok(s.finishedAt === before || s.finishedAt! > before!, 'either untouched or finished before the stop');
    assert.ok(model.allTests().every(x => !['running', 'queued'].includes(model.state(x.id).status)));
  });
}
