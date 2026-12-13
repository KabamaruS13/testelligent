import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs Go tests, testify suite methods and godog scenarios with Delve, through the Go extension. */
export async function run(): Promise<void> {
  const { model, runs, root, step, finished } = await start();
  const stops = recordStops('go');
  const calc = path.join(root, 'Calculator');
  const find = (name: string) => model.allTests().find(x => (x.title ?? x.method) === name && x.project.startsWith(calc + '#'))!;

  for (const [name, file, text] of [['TestAdds', 'calc_test.go', 'if Add(1, 2) != 3'], ['TestAddsOne', 'suite_test.go', 's.Equal(2, Add(s.base, 1))']]) {
    await step(`debugs ${name} and stops at the breakpoint`, async () => {
      const line = await breakAt(path.join(calc, file), text);
      stops.length = 0;
      const t = find(name);
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [[file, line]], model.state(t.id).note);
      assert.equal(model.state(t.id).status, 'passed', model.state(t.id).note);
      for (const other of ['TestFails', 'TestFailsInSuite']) assert.equal(model.state(find(other).id).status, 'none', 'only the chosen test ran');
    });
  }

  await step('debugs several tests in one run, with the environment and results', async () => {
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    const chosen = ['TestFails', 'TestReadsEnvironment', 'TestAddsMany', 'TestFailsInSuite', 'TestUpper'].map(find);
    await runs.run({ refs: chosen.map(t => ({ kind: 'test' as const, id: t.id })), debug: true, env: { TESTELLIGENT_SAMPLE: 'on' } });
    assert.deepEqual(chosen.map(t => model.state(t.id).status), ['failed', 'passed', 'failed', 'failed', 'passed']);
    assert.equal(model.state(chosen[0].id).results[0].message, 'got 2, want 3');
    assert.equal(model.state(chosen[0].id).results[0].stdout, 'printed by TestFails');
    assert.equal(model.state(chosen[2].id).results.length, 2);
  });

  await step('debugs a godog scenario and stops in its step definition', async () => {
    const shop = path.join(root, 'Shop');
    const line = await breakAt(path.join(shop, 'shop_test.go'), 'got := Sum(');
    stops.length = 0;
    const inShop = (name: string) => model.allTests().find(x => x.project.startsWith(shop + '#') && (x.title ?? x.method) === name)!;
    const t = inShop('Wrong sum');
    await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
    assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [['shop_test.go', line]], model.state(t.id).note);
    assert.equal(model.state(t.id).status, 'failed', model.state(t.id).note);
    assert.equal(model.state(inShop('Add two numbers').id).status, 'none', 'only the chosen scenario ran');
  });

  await step('stopping a run ends its debug session', async () => {
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    const t = find('TestUpper');
    const before = model.state(t.id).finishedAt;
    // The test itself is quick, so wait for the session to start rather than look for it.
    const started = new Promise<void>(resolve => { const d = vscode.debug.onDidStartDebugSession(() => { d.dispose(); resolve(); }); });
    void runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
    await started;
    runs.stop();
    await finished();
    await until('the session to end', () => !vscode.debug.activeDebugSession, 30_000);
    assert.equal(model.state(t.id).finishedAt, before);
  });
}
