import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs a test of each framework with VS Code's own JavaScript debugger. */
export async function run(): Promise<void> {
  const { model, runs, root, step, finished } = await start();
  const stops = recordStops('*');
  const find = (app: string, name: string) => model.allTests().find(x => x.project.startsWith(path.join(root, app)) && (x.title ?? x.method) === name)!;
  for (const [app, name, file, text, times] of [
    ['jest-app', 'adds', 'jest-app/calculator.test.js', 'expect(2 + 2).toBe(4)', 1],
    ['vitest-app', 'adds', 'vitest-app/src/calculator.test.ts', 'expect(2 + 2).toBe(4)', 1],
    ['mocha-app', 'adds', 'mocha-app/test/calculator.test.js', 'assert.strictEqual(2 + 2, 4)', 1],
    ['mocha-app', 'runs TypeScript', 'mocha-app/test/deep/typed.test.ts', 'assert.equal(n, 1)', 1],
    ['playwright-app', 'adds', 'playwright-app/e2e/calculator.spec.ts', 'expect(2 + 2).toBe(4)', 2], // two projects
    ['playwright-app', 'uses the integration config', 'playwright-app/integration/login.check.js', "expect(kind).toBe('integration')", 1],
    ['cucumber-app', 'Add two numbers', 'cucumber-app/features/support/steps.js', 'this.result = this.first + this.second', 1],
  ] as const) {
    await step(`debugs ${app} (${name}) and stops at the breakpoint`, async () => {
      const line = await breakAt(path.join(root, file), text);
      stops.length = 0;
      const t = find(app, name);
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), Array(times).fill([path.basename(file), line]), model.state(t.id).note);
      assert.equal(model.state(t.id).status, 'passed', model.state(t.id).note);
    });
  }
  await step('stopping a run ends its debug session', async () => {
    void runs.run({ refs: [{ kind: 'test', id: find('jest-app', 'adds').id }], debug: true, env: {} });
    await until('the debug session', () => vscode.debug.activeDebugSession);
    runs.stop();
    await finished();
    await until('the sessions to end', () => !vscode.debug.activeDebugSession, 30_000);
  });
}
