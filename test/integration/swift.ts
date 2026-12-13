import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openAt, start, until } from '../helpers/editor';

export async function run(): Promise<void> {
  const { model, sessions, runs, root, step, finished, errors } = await start();
  const tests = path.join(root, 'Calculator/Tests/CalculatorTests');
  const find = (name: string) => {
    const t = model.allTests().find(x => (x.title ?? x.method) === name || x.method === name);
    assert.ok(t, name);
    return t;
  };
  const status = (name: string) => model.state(find(name).id).status;

  await step('finds the XCTest and Swift Testing tests of the package', async () => {
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`), ['Calculator:Swift Testing, XCTest']);
    assert.equal(model.allTests().length, 11);
    assert.equal(find('Adds many').method, 'addsMany(a:b:sum:)');
  });

  await step('runs all tests in one swift test run', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    assert.deepEqual(model.allTests().filter(t => t.fromResults || ['none', 'inconclusive', 'running', 'queued'].includes(model.state(t.id).status)).map(t => t.method), []);
    assert.equal(status('testAdds'), 'passed');
    assert.equal(status('testFails'), 'failed');
    assert.equal(status('adds()'), 'passed');
    assert.equal(status('Adds many'), 'failed');
    assert.equal(status('skipped()'), 'skipped');
    assert.equal(model.state(find('Adds many').id).results.length, 2);
  });

  await step('environment variables reach both frameworks when rerunning failed tests', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const before = model.state(find('adds()').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    assert.equal(status('testReadsEnvironment'), 'passed');
    assert.equal(status('readsEnvironment()'), 'passed');
    assert.equal(model.state(find('adds()').id).finishedAt, before, 'passed tests did not run again');
  });

  await step('runs the test and the suite at the cursor', async () => {
    await openAt(path.join(tests, 'XCTestTests.swift'), 'func testAdds');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'CalculatorXCTests.testAdds');
    const other = model.state(find('freeStanding()').id).finishedAt;
    const works = model.state(find('works()').id).finishedAt!;
    await openAt(path.join(tests, 'SwiftTestingTests.swift'), 'struct Nested');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.ok(model.state(find('works()').id).finishedAt! > works);
    assert.equal(model.state(find('freeStanding()').id).finishedAt, other);
  });

  await step('finds new tests in saved and new files', async () => {
    const file = path.join(tests, 'XCTestTests.swift');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\}\s*$/, '\n    func testAddedLater() {}\n}\n'));
    await until('the new test', () => model.allTests().find(t => t.method === 'testAddedLater'));
    fs.writeFileSync(path.join(tests, 'FreshTests.swift'), 'import Testing\n\n@Test func fresh() {}\n');
    await until('the new file', () => model.allTests().find(t => t.method === 'fresh()'));
  });

  await step('a compile error is shown once and keeps earlier results', async () => {
    const file = path.join(tests, 'FreshTests.swift');
    fs.writeFileSync(file, 'import Testing\n\n@Test func fresh() { let x = }\n');
    const t = find('adds()');
    const before = model.state(t.id).finishedAt;
    await runs.run({ refs: [{ kind: 'project', project: t.project }], debug: false, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /could not run Calculator: The build failed before any test ran[\s\S]*FreshTests\.swift:3:\d+: error: /);
    errors.length = 0;
    assert.equal(model.state(t.id).finishedAt, before);
    fs.rmSync(file);
  });

  await step('debugging without LLDB DAP explains what is missing', async () => {
    await runs.run({ refs: [{ kind: 'all' }], debug: true, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Debugging Swift tests needs the LLDB DAP extension/);
    errors.length = 0;
  });
}
