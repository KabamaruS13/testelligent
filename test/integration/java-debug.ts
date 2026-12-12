import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs tests of both build tools with Microsoft's Debugger for Java. */
export async function run(): Promise<void> {
  const { model, runs, root, step, finished } = await start();
  let shown: string | undefined;
  // With the file closed beforehand, whatever opens is what VS Code shows for the stopped line.
  let look = false;
  const stops = recordStops('java', async () => {
    if (look) shown = await until('an editor for the stopped line', () => vscode.window.activeTextEditor?.document.uri.fsPath, 15_000);
  });
  for (const [module, name, file, text] of [
    ['gradle-app/junit', 'adds', 'CalculatorTest.java', 'System.out.println("adding 2 and 2")'],
    ['maven-app/junit', 'adds', 'CalculatorTest.java', 'System.out.println("adding 2 and 2")'],
    ['maven-app/testng', 'adds', 'ShopTest.java', 'System.out.println("adding 2 and 2")'],
    ['gradle-app/cucumber', 'Add two numbers', 'Steps.java', 'result = first + second;'],
  ]) {
    await step(`debugs ${module} and stops at the breakpoint`, async () => {
      const line = await breakAt(path.join(root, module, 'src/test/java/samples', file), text);
      stops.length = 0;
      const t = model.allTests().find(x => x.project.startsWith(path.join(root, module) + '#') && (x.title ?? x.method) === name)!;
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [[file, line]], model.state(t.id).note);
      assert.equal(model.state(t.id).status, 'passed', model.state(t.id).note);
    });
  }
  await step('stopping a run ends its debug session', async () => {
    const t = model.allTests().find(x => x.project.startsWith(path.join(root, 'gradle-app/junit') + '#') && x.method === 'adds')!;
    const before = model.state(t.id).finishedAt;
    void runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
    await until('the debug session', () => vscode.debug.activeDebugSession);
    runs.stop();
    await finished();
    await until('the session to end', () => !vscode.debug.activeDebugSession, 30_000);
    assert.equal(model.state(t.id).finishedAt, before);
  });

  const kotlin = path.join(root, 'gradle-app/kotlin/src/test/kotlin/samples');
  fs.writeFileSync(path.join(kotlin, 'OwnFileTest.kt'), 'package samples\n\nimport io.kotest.core.spec.style.FunSpec\n\nclass OwnFileTest : FunSpec({\n    context("block") {\n        test("in its own file") {\n            println("here")\n        }\n    }\n})\n');
  await until('the new spec', () => model.allTests().find(t => t.method === 'in its own file'));
  // The debugger finds Kotlin classes by the name of their file.
  for (const [name, file, text] of [['adds', 'CalculatorTest.kt', 'println("adding 2 and 2")'], ['in its own file', 'OwnFileTest.kt', 'println("here")']]) {
    await step(`debugs Kotlin and stops in the source of ${file}`, async () => {
      const line = await breakAt(path.join(kotlin, file), text);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      look = true;
      stops.length = 0;
      const t = model.allTests().find(x => x.method === name && x.file?.endsWith(file))!;
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      look = false;
      assert.deepEqual(stops, [{ file: path.join(kotlin, file), line }], model.state(t.id).note);
      assert.equal(shown, path.join(kotlin, file), 'VS Code opens the source, not a copy');
      assert.equal(model.state(t.id).status, 'passed', model.state(t.id).note);
    });
  }

  await step('no debug session is left running', async () => {
    await until('debug sessions to end', () => !vscode.debug.activeDebugSession, 30_000);
  });
}
