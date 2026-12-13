import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { breakAt, recordStops, start, until } from '../helpers/editor';

/** Debugs XCTest and Swift Testing tests with LLVM's LLDB DAP. */
export async function run(): Promise<void> {
  const { model, runs, root, step, finished } = await start();
  const stops = recordStops('lldb-dap');
  const tests = path.join(root, 'Calculator/Tests/CalculatorTests');
  const find = (name: string) => model.allTests().find(x => x.method === name)!;

  for (const [name, file] of [['testAdds', 'XCTestTests.swift'], ['adds()', 'SwiftTestingTests.swift']]) {
    await step(`debugs ${name} and stops at the breakpoint`, async () => {
      const line = await breakAt(path.join(tests, file), 'print("adding 2 and 2")');
      stops.length = 0;
      const t = find(name);
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [[file, line]], model.state(t.id).note);
      assert.equal(model.state(t.id).status, 'passed', model.state(t.id).note);
      for (const other of ['freeStanding()', 'testFails']) assert.equal(model.state(find(other).id).status, 'none', 'only the chosen test ran');
    });
  }

  await step('debugs tests of both frameworks in one run, with the environment and results', async () => {
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    const chosen = ['testFails', 'testReadsEnvironment', 'readsEnvironment()', 'addsMany(a:b:sum:)'].map(find);
    await runs.run({ refs: chosen.map(t => ({ kind: 'test' as const, id: t.id })), debug: true, env: { TESTELLIGENT_SAMPLE: 'on' } });
    assert.deepEqual(chosen.map(t => model.state(t.id).status), ['failed', 'passed', 'passed', 'failed']);
    assert.match(model.state(chosen[0].id).results[0].message!, /XCTAssertEqual failed/);
    assert.equal(model.state(chosen[3].id).results.length, 2);
  });

  for (const p of ['Shop', 'Basket']) {
    await step(`debugs a CucumberSwift scenario in ${p} and stops in its step definition`, async () => {
      const file = path.join(root, p, `Tests/${p}Tests/Steps.swift`);
      const line = await breakAt(file, 'numbers.append(try match.first');
      stops.length = 0;
      const t = model.allTests().find(x => x.project.startsWith(path.join(root, p) + '#') && x.method === 'Wrong sum')!;
      const other = model.allTests().find(x => x.project.startsWith(path.join(root, p) + '#') && x.method === 'Add two numbers')!;
      await runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
      assert.deepEqual(stops.map(s => [path.basename(s.file), s.line]), [['Steps.swift', line]], model.state(t.id).note);
      assert.equal(model.state(t.id).status, 'failed', model.state(t.id).note);
      assert.equal(model.state(other.id).status, 'none', 'only the chosen scenario ran');
    });
  }

  await step('stopping a run ends its debug session', async () => {
    const t = find('works()');
    const before = model.state(t.id).finishedAt;
    void runs.run({ refs: [{ kind: 'test', id: t.id }], debug: true, env: {} });
    await until('the debug session', () => vscode.debug.activeDebugSession, 120_000);
    runs.stop();
    await finished();
    await until('the session to end', () => !vscode.debug.activeDebugSession, 30_000);
    assert.equal(model.state(t.id).finishedAt, before);
  });
}
