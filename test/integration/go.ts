import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openAt, start, until } from '../helpers/editor';

export async function run(): Promise<void> {
  const { model, sessions, runs, root, step, finished, errors } = await start();
  const calc = path.join(root, 'Calculator');
  const find = (name: string, project = 'Calculator') => {
    const t = model.allTests().find(x => x.project.startsWith(path.join(root, project) + '#') && (x.title ?? x.method) === name);
    assert.ok(t, name);
    return t;
  };
  const status = (name: string, project?: string) => model.state(find(name, project).id).status;

  await step('finds the Go modules, their tests, suites and scenarios', async () => {
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`).sort(), ['calculator:go test, testify', 'shop:go test, godog']);
    assert.equal(model.allTests().length, 12 + 6);
  });

  await step('runs all tests with go test', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    assert.deepEqual(model.allTests().filter(t => t.fromResults || ['none', 'inconclusive', 'running', 'queued'].includes(model.state(t.id).status)).map(t => t.method), []);
    assert.equal(status('TestAdds'), 'passed');
    assert.equal(status('TestFails'), 'failed');
    assert.equal(status('TestSkipped'), 'skipped');
    assert.equal(status('TestFailsInSuite'), 'failed');
    assert.equal(status('TestPanics'), 'failed');
    assert.equal(model.state(find('TestAddsMany').id).results.length, 2);
    assert.equal(status('Add two numbers', 'Shop'), 'passed');
    assert.equal(status('Wrong sum', 'Shop'), 'failed');
    assert.equal(model.state(find('Add <a> and <b>', 'Shop').id).results.length, 2);
  });

  await step('environment variables reach tests and scenarios when rerunning failed tests', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const before = model.state(find('TestAdds').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    assert.equal(status('TestReadsEnvironment'), 'passed');
    assert.equal(status('Reads the environment', 'Shop'), 'passed');
    assert.equal(model.state(find('TestAdds').id).finishedAt, before, 'passed tests did not run again');
  });

  await step('runs the scenario and the example row at the cursor', async () => {
    const feature = path.join(root, 'Shop/features/calculator.feature');
    const plain = model.state(find('TestPlain', 'Shop').id).finishedAt;
    const other = model.state(find('Add two numbers', 'Shop').id).finishedAt;
    await openAt(feature, 'Scenario: Wrong sum');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'Wrong sum');
    assert.equal(status('Wrong sum', 'Shop'), 'failed');
    assert.equal(model.state(find('Wrong sum', 'Shop').id).results[0].message, 'expected 3, got 2');
    const outline = model.state(find('Add <a> and <b>', 'Shop').id).finishedAt!;
    await openAt(feature, '| 2 | 2 | 5');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.ok(model.state(find('Add <a> and <b>', 'Shop').id).finishedAt! > outline);
    assert.equal(model.state(find('Add two numbers', 'Shop').id).finishedAt, other, 'other scenarios did not run');
    assert.equal(model.state(find('TestPlain', 'Shop').id).finishedAt, plain, 'other tests keep their results');
  });

  await step('runs the test and the suite at the cursor', async () => {
    await openAt(path.join(calc, 'calc_test.go'), 'func TestAdds(');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'TestAdds');
    const other = model.state(find('TestUpper').id).finishedAt;
    const inSuite = model.state(find('TestAddsOne').id).finishedAt!;
    await openAt(path.join(calc, 'suite_test.go'), 'type MathSuite struct');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.ok(model.state(find('TestAddsOne').id).finishedAt! > inSuite);
    assert.equal(status('TestFailsInSuite'), 'failed');
    assert.equal(model.state(find('TestUpper').id).finishedAt, other);
  });

  await step('finds new tests in saved and new files', async () => {
    const file = path.join(calc, 'calc_test.go');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\nfunc TestAddedLater(t *testing.T) {}\n');
    await until('the new test', () => model.allTests().find(t => t.method === 'TestAddedLater'));
    fs.writeFileSync(path.join(calc, 'strs/fresh_test.go'), 'package strs_test\n\nimport "testing"\n\nfunc TestFresh(t *testing.T) {}\n');
    await until('the new file', () => model.allTests().find(t => t.method === 'TestFresh'));
  });

  await step('a compile error is shown once and keeps earlier results', async () => {
    const file = path.join(calc, 'fresh_test.go');
    fs.writeFileSync(file, 'package calculator\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { x := }\n');
    const t = find('TestAdds');
    const before = model.state(t.id).finishedAt;
    await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: false, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /could not run calculator: The build failed[\s\S]*fresh_test\.go:5:\d+: error: /);
    errors.length = 0;
    assert.equal(model.state(t.id).finishedAt, before);
    fs.rmSync(file);
  });

  await step('debugging without the Go extension explains what is missing', async () => {
    await runs.run({ refs: [{ kind: 'all' }], debug: true, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Debugging Go tests needs the Go extension/);
    errors.length = 0;
  });
}
