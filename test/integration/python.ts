import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openAt, start, until } from '../helpers/editor';

export async function run(): Promise<void> {
  const { model, sessions, root, step, finished, errors } = await start();
  const find = (app: string, name: string) => {
    const t = model.allTests().find(x => x.project.startsWith(path.join(root, app)) && (x.title ?? x.method) === name);
    assert.ok(t, `${name} in ${app}`);
    return t;
  };
  const status = (app: string, name: string) => model.state(find(app, name).id).status;

  await step('finds pytest, unittest, pytest-bdd and behave tests', async () => {
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`).sort(), ['behave_app:behave', 'pytest-app:pytest', 'pytest_bdd_app:pytest', 'unittest_app:unittest']);
    assert.equal(model.allTests().length, 9 + 6 + 6 + 5);
  });

  await step('runs every framework together', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    assert.ok(model.allTests().every(t => !t.fromResults && !['none', 'inconclusive', 'running', 'queued'].includes(model.state(t.id).status)), JSON.stringify(model.allTests().map(t => [t.method, model.state(t.id).status])));
    assert.equal(status('pytest_app', 'test_adds'), 'passed');
    assert.equal(status('pytest_app', 'test_fails'), 'failed');
    assert.equal(status('unittest_app', 'test_sub_tests'), 'failed');
    assert.equal(status('pytest_bdd_app', '2.5 rounds to 2'), 'passed');
    assert.equal(status('behave_app', 'Not ready yet'), 'skipped');
  });

  await step('environment variables reach all of them when rerunning failed tests', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const before = model.state(find('pytest_app', 'test_adds').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    assert.equal(status('pytest_app', 'test_reads_environment'), 'passed');
    assert.equal(status('unittest_app', 'test_reads_environment'), 'passed');
    assert.equal(status('pytest_bdd_app', 'Reads the environment'), 'passed');
    assert.equal(status('behave_app', 'Reads the environment'), 'passed');
    assert.equal(model.state(find('pytest_app', 'test_adds').id).finishedAt, before, 'passed tests did not run again');
  });

  await step('runs the test, the class and the scenario at the cursor', async () => {
    const app = path.join(root, 'pytest_app/tests/test_calculator.py');
    await openAt(app, 'assert 2 + 2 == 4');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'test_adds');
    await openAt(app, 'class TestLid');
    const before = model.state(find('pytest_app', 'test_opens').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'TestBox.TestLid');
    assert.equal(model.state(find('pytest_app', 'test_opens').id).finishedAt, before);
    await openAt(path.join(root, 'behave_app/features/calculator.feature'), '| 2 | 2 | 5');
    const outline = find('behave_app', 'Add <a> and <b>').id;
    const earlier = model.state(outline).finishedAt!;
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'Add <a> and <b>');
    assert.ok(model.state(outline).finishedAt! > earlier);
    assert.equal(model.state(outline).results.length, 3);
  });

  await step('runs through VS Code\'s Testing API', async () => {
    const id = find('unittest_app', 'test_adds').id;
    const before = model.state(id).finishedAt!;
    await vscode.commands.executeCommand('testing.runAll');
    await until('a new result', () => model.state(id).finishedAt! > before);
    await finished();
  });

  await step('finds a new test in a saved file, and a whole new project', async () => {
    const file = path.join(root, 'pytest_app/tests/nested/test_more.py');
    fs.appendFileSync(file, '\n\ndef test_added_later():\n    pass\n');
    await until('the new test', () => model.allTests().find(t => t.method === 'test_added_later'));
    const fresh = path.join(root, 'fresh');
    fs.mkdirSync(fresh);
    fs.writeFileSync(path.join(fresh, 'pyproject.toml'), '[project]\nname = "fresh"\n');
    fs.writeFileSync(path.join(fresh, 'test_fresh.py'), 'def test_new_project():\n    pass\n');
    await until('the new project', () => [...model.projects.values()].find(p => p.name === 'fresh'));
    assert.ok(model.allTests().some(t => t.method === 'test_new_project'));
  });

  await step('debugging without the Python Debugger extension explains what is missing', async () => {
    await vscode.commands.executeCommand('testelligent.debugAll');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Debugging Python tests needs the Python Debugger extension/);
    errors.length = 0;
  });
}
