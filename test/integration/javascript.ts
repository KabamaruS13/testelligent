import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openAt, start, until } from '../helpers/editor';

export async function run(): Promise<void> {
  const { model, sessions, runs, root, step, finished, errors, discoveryPanel } = await start();
  const find = (app: string, name: string) => {
    const t = model.allTests().find(x => x.project.startsWith(path.join(root, app)) && (x.title ?? x.method) === name);
    assert.ok(t, `${name} in ${app}`);
    return t;
  };
  const status = (app: string, name: string) => model.state(find(app, name).id).status;
  const apps = ['jest-app', 'vitest-app', 'mocha-app', 'playwright-app'];

  await step('finds tests of all five frameworks', async () => {
    assert.deepEqual([...model.projects.values()].map(p => `${p.name}:${p.framework}`).sort(), ['cucumber-app:cucumber', 'jest-app:jest', 'mocha-app:mocha', 'playwright-app (playwright):playwright', 'playwright-app (playwright: integration):playwright', 'vitest-app:vitest']);
    assert.equal(model.allTests().length, 10 + 6 + 7 + 4 + 2 + 5);
  });

  await step('runs every framework together', async () => {
    await vscode.commands.executeCommand('testelligent.runAll');
    await finished();
    assert.deepEqual(model.allTests().filter(t => t.fromResults || ['none', 'inconclusive', 'running', 'queued'].includes(model.state(t.id).status)).map(t => [t.project, t.method]), []);
    for (const app of apps) {
      assert.equal(status(app, 'adds'), 'passed', app);
      assert.equal(status(app, 'fails'), 'failed', app);
      assert.equal(status(app, 'skipped'), 'skipped', app);
    }
    assert.equal(status('cucumber-app', 'Adding goes wrong'), 'failed');
    assert.equal(status('playwright-app', 'uses the integration config'), 'passed');
  });

  await step('environment variables reach all of them when rerunning failed tests', async () => {
    sessions.setEnv('workspace', [{ name: 'TESTELLIGENT_SAMPLE', value: 'on', enabled: true }]);
    const before = model.state(find('jest-app', 'adds').id).finishedAt;
    await vscode.commands.executeCommand('testelligent.rerunFailed');
    await finished();
    for (const app of apps) assert.equal(status(app, 'reads the environment'), 'passed', app);
    assert.equal(status('cucumber-app', 'Reads the environment'), 'passed');
    assert.equal(model.state(find('jest-app', 'adds').id).finishedAt, before, 'passed tests did not run again');
  });

  await step('runs the test and the group at the cursor', async () => {
    const file = path.join(root, 'vitest-app/src/calculator.test.ts');
    await openAt(file, 'expect(true as boolean)');
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'nested.works');
    await openAt(file, "describe('Calculator'");
    const outside = model.state(find('vitest-app', 'reads the environment').id).finishedAt;
    const inside = model.state(find('vitest-app', 'skipped').id).finishedAt!;
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(sessions.active?.name, 'Calculator');
    assert.ok(model.state(find('vitest-app', 'skipped').id).finishedAt! > inside);
    assert.equal(model.state(find('vitest-app', 'reads the environment').id).finishedAt, outside);
  });

  await step('runs a test of a named Playwright config at the cursor', async () => {
    const id = find('playwright-app', 'uses the integration config').id;
    const before = model.state(id).finishedAt!;
    const other = model.state(find('playwright-app', 'adds').id).finishedAt;
    await openAt(path.join(root, 'playwright-app/integration/login.check.js'), "toBe('integration')");
    await vscode.commands.executeCommand('testelligent.runContext');
    await finished();
    assert.equal(model.state(id).status, 'passed');
    assert.ok(model.state(id).finishedAt! > before);
    assert.equal(model.state(find('playwright-app', 'adds').id).finishedAt, other);
  });

  await step('finds the tests of a Playwright config as soon as it is added', async () => {
    const app = path.join(root, 'playwright-app');
    fs.mkdirSync(path.join(app, 'smoke'));
    fs.writeFileSync(path.join(app, 'smoke/up.js'), "const { test } = require('../integration/fixtures');\ntest('is up', () => {});\n");
    fs.writeFileSync(path.join(app, 'playwright.smoke.config.js'), "module.exports = { testDir: './smoke', testMatch: '*.js' };\n");
    const t = await until('the smoke test', () => model.allTests().find(x => x.method === 'is up'));
    assert.equal(model.projects.get(t.project)?.name, 'playwright-app (playwright: smoke)');
  });

  await step('explains a missing file, and follows when the config changes', async () => {
    const config = path.join(root, 'playwright-app/playwright.smoke.config.js');
    const file = path.join(root, 'playwright-app/smoke/down.check.js');
    fs.writeFileSync(config, "module.exports = { testDir: './smoke', testMatch: 'up.js' };\n");
    fs.writeFileSync(file, "const { test } = require('../integration/fixtures');\ntest('is down', () => {});\n");
    await vscode.commands.executeCommand('testelligent.explainFile', vscode.Uri.file(file));
    await until('the page', () => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Test Discovery');
    await until('its script', () => discoveryPanel.loaded);
    await until('the reason', () => /playwright\.smoke\.config\.js takes files named up\.js/.test(discoveryPanel.state().file?.summary ?? ''));
    fs.writeFileSync(config, "module.exports = { testDir: './smoke', testMatch: '*.js' };\n");
    await until('the answer to change', () => discoveryPanel.state().file?.summary === 'Its test is listed under playwright-app (playwright: smoke).');
    const all = discoveryPanel.state().report.languages.flatMap(l => l.projects);
    assert.equal(all.reduce((n, p) => n + p.tests, 0), model.allTests().length);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  await step('runs through VS Code\'s Testing API', async () => {
    const id = find('mocha-app', 'adds').id;
    const before = model.state(id).finishedAt!;
    await vscode.commands.executeCommand('testing.runAll');
    await until('a new result', () => model.state(id).finishedAt! > before);
    await finished();
  });

  await step('keeps tests while a file is half typed, and finds new ones', async () => {
    const file = path.join(root, 'jest-app/calculator.test.js');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text + '\ntest("half", () => { const a = ; });\n');
    await new Promise(r => setTimeout(r, 1500));
    assert.ok(find('jest-app', 'adds'));
    fs.writeFileSync(file, text + '\ntest("added later", () => {});\n');
    await until('the new test', () => model.allTests().find(t => t.method === 'added later'));
    const fresh = path.join(root, 'vitest-app/src/fresh.test.ts');
    fs.writeFileSync(fresh, "import { test } from 'vitest';\ntest('in a new file', () => {});\n");
    await until('the new file', () => model.allTests().find(t => t.method === 'in a new file'));
  });

  await step('stopping a run restores the earlier results', async () => {
    const id = find('playwright-app', 'adds').id;
    const before = model.state(id).finishedAt;
    void runs.run({ refs: [{ kind: 'project', project: find('playwright-app', 'adds').project }], debug: false, env: {} });
    await until('the run', () => runs.running);
    runs.stop();
    await finished();
    assert.equal(model.state(id).status, 'passed');
    assert.equal(model.state(id).finishedAt, before);
    assert.deepEqual(errors, []);
  });
}
