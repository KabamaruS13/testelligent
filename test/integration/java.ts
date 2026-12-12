import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openAt, start, until } from '../helpers/editor';

export async function run(): Promise<void> {
  const { model, sessions, runs, root, step, finished, errors } = await start();
  const find = (module: string, name: string) => {
    const t = model.allTests().find(x => x.project.startsWith(path.join(root, module)) && (x.title ?? x.method) === name);
    assert.ok(t, `${name} in ${module}`);
    return t;
  };
  const status = (module: string, name: string) => model.state(find(module, name).id).status;

  await step('finds the tests of every Gradle and Maven module', async () => {
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`).sort(), ['gradle-app/cucumber:Cucumber', 'gradle-app/junit:JUnit', 'gradle-app/testng:TestNG', 'junit4:JUnit', 'kotlin:JUnit, Kotest', 'maven-app/cucumber:Cucumber', 'maven-app/junit:JUnit', 'maven-app/testng:TestNG']);
    assert.equal(model.allTests().length, (5 + 8 + 4 + 20 + 5) + (5 + 10 + 5));
  });

  await step('runs both builds together', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    assert.deepEqual(model.allTests().filter(t => t.fromResults || ['none', 'inconclusive', 'running', 'queued'].includes(model.state(t.id).status)).map(t => [t.project, t.method]), []);
    for (const build of ['gradle-app', 'maven-app']) {
      assert.equal(status(`${build}/junit`, 'adds'), 'passed');
      assert.equal(status(`${build}/junit`, 'Has a nice name'), 'passed');
      assert.equal(status(`${build}/testng`, 'fails'), 'failed');
      assert.equal(status(`${build}/cucumber`, 'Not ready yet'), 'skipped');
    }
    assert.equal(status('gradle-app/kotlin', 'have letters'), 'passed');
    for (const build of ['gradle-app', 'maven-app']) assert.ok(model.state(find(`${build}/junit`, 'fails').id).results[0].stackTrace!.includes(path.join(root, build, 'junit')), 'stack traces point into the own module');
  });

  await step('environment variables reach both build tools when rerunning failed tests', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const before = model.state(find('maven-app/junit', 'adds').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    for (const m of ['gradle-app/junit', 'gradle-app/testng', 'gradle-app/kotlin', 'maven-app/junit', 'maven-app/testng']) assert.equal(status(m, 'readsEnvironment'), 'passed', m);
    for (const m of ['gradle-app/cucumber', 'maven-app/cucumber']) assert.equal(status(m, 'Reads the environment'), 'passed', m);
    assert.equal(model.state(find('maven-app/junit', 'adds').id).finishedAt, before, 'passed tests did not run again');
  });

  await step('runs the Kotlin test, the Kotest block and the scenario at the cursor', async () => {
    const spec = path.join(root, 'gradle-app/kotlin/src/test/kotlin/samples');
    await openAt(path.join(spec, 'CalculatorTest.kt'), 'fun `fails with a readable name`');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'CalculatorTest.fails with a readable name');
    const other = model.state(find('gradle-app/kotlin', 'sells').id).finishedAt;
    const loop = model.state(find('gradle-app/kotlin', 'loop $n').id).finishedAt!;
    await openAt(path.join(spec, 'KotestSpecs.kt'), 'context("inside a context")');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'FunSpecTest.inside a context');
    assert.ok(model.state(find('gradle-app/kotlin', 'loop $n').id).finishedAt! > loop);
    assert.equal(model.state(find('gradle-app/kotlin', 'sells').id).finishedAt, other);
    await openAt(path.join(root, 'gradle-app/cucumber/src/test/resources/samples/calculator.feature'), '| 2 | 2 | 5');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'Add <a> and <b>');
    assert.equal(model.state(find('gradle-app/cucumber', 'Add <a> and <b>').id).results.length, 3);
  });

  await step('finds new tests in saved and new files', async () => {
    const dir = path.join(root, 'maven-app/junit/src/test/java/samples');
    const file = path.join(dir, 'OldStyleTest.java');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\}\s*$/, '    @Test\n    public void addedLater() {\n    }\n}\n'));
    await until('the new test', () => model.allTests().find(t => t.method === 'addedLater'));
    fs.writeFileSync(path.join(dir, 'FreshTest.java'), 'package samples;\nclass FreshTest { @org.junit.jupiter.api.Test void fresh() {} }\n');
    await until('the new file', () => model.allTests().find(t => t.method === 'fresh'));
  });

  await step('a compile error is shown once and keeps earlier results', async () => {
    const file = path.join(root, 'gradle-app/junit/src/test/java/samples/CalculatorTest.java');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('assertEquals(4, 2 + 2);', 'assertEquals(4, 2 + );'));
    const t = find('gradle-app/junit', 'adds');
    const before = model.state(t.id).finishedAt;
    await runs.run({ refs: [{ kind: 'project', project: t.project }], debug: false, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /could not run gradle-app\/junit: The build failed before any test ran[\s\S]*illegal start of expression/);
    errors.length = 0;
    assert.equal(model.state(t.id).finishedAt, before);
  });

  await step('stopping a run restores the earlier results', async () => {
    const t = find('maven-app/testng', 'adds');
    const before = model.state(t.id).finishedAt;
    void runs.run({ refs: [{ kind: 'project', project: t.project }], debug: false, env: {} });
    await until('the run', () => runs.running);
    await new Promise(r => setTimeout(r, 500));
    runs.stop();
    await finished();
    assert.equal(model.state(t.id).finishedAt, before);
  });

  await step('debugging without the Java debugger explains what is missing', async () => {
    await runs.run({ refs: [{ kind: 'all' }], debug: true, env: {} });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Debugging Java and Kotlin tests needs the Debugger for Java extension/);
    errors.length = 0;
  });
}
