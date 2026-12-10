import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs tests of both build tools with Microsoft's Debugger for Java. */
export async function run(): Promise<void> {
  const { model, runs, root, step } = await start();
  const stops = recordStops('java');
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
  await step('no debug session is left running', async () => {
    await until('debug sessions to end', () => !vscode.debug.activeDebugSession, 30_000);
  });
}
