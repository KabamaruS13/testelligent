import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { javascriptAdapter, nameFilter, ownFrames } from '../../src/javascript/adapter';
import { configStrings, findJsProjects } from '../../src/javascript/projects';
import { playwrightConfig } from '../../src/javascript/playwright';
import type { Selector } from '../../src/languages/adapter';
import { globToRegExp } from '../../src/languages/globs';
import { linkify, stackLocations } from '../../src/links';
import { caseLabel, TestModel, type TestInfo } from '../../src/model';
import type { LiveResult } from '../../src/results';
import { javascriptSamples } from '../helpers/javascript';
import { scanJavaScript, titlePattern } from '../../src/javascript/scan';

const titles = (source: string, file = 'a.test.ts') => scanJavaScript(source, file).tests.map(t => `${[...t.groups, t.title].join(' > ')}${t.dynamic ? ' *' : ''}`);

test('finds groups and tests in every style', () => {
  assert.deepEqual(titles(`
import { it as spec, describe } from 'vitest';
describe('A', () => {
  spec('one', () => {});
  it.only('two', async () => {});
  test.concurrent.skip("three's", { timeout: 1 }, () => {});
  describe.skip(\`B\`, function () { fit('four', done => done()); });
  describe(Calculator, () => { it('five ' + 'six', () => {}); });
  describe(Calculator.name, () => { it('seven', () => {}); });
});
xit('eight', () => {});
it('pending');
test.todo('later');
specify('by reference', helper);
it('wrapped', inject([], () => {}));
`), ['A > one', 'A > two', "A > three's", 'A > B > four', 'A > Calculator > five six', 'A > Calculator > seven', 'eight', 'pending', 'later', 'by reference', 'wrapped']);
});

test('marks rows, loops and computed titles as dynamic', () => {
  assert.deepEqual(titles(`
describe.each([1, 2])('size %i', n => { it('fits', () => {}); });
it.each\`a | b
\${1} | \${2}\`('adds $a', () => {});
test.for([1])('for %s', () => {});
for (const x of y) { it(\`loop \${x.name}\`, () => {}); it(x, () => {}); }
cases.forEach(c => test('case ' + c.id, () => {}));
it.skipIf(win)('not on Windows', () => {});
`), ['size %i > fits *', 'adds $a *', 'for %s *', 'loop ${x.name} *', '${x} *', 'case ${c.id} *', 'not on Windows']);
});

test('understands Playwright groups, tags, conditions and extended tests', () => {
  const s = scanJavaScript(`
import { test as base, expect } from '@playwright/test';
const test = base.extend<{ page: string }>({ page: async ({}, use) => { await use('x'); } });
const check = test.extend({});
test.use({ locale: 'el' });
test.describe.serial('Shop', { tag: '@shop' }, () => {
  test.beforeEach(async () => {});
  test.skip(process.platform === 'win32', 'not there');
  test('buys @fast', { tag: ['@money', '@slow'] }, async () => { await test.step('pay', async () => {}); });
  test.fixme('refunds', async () => {});
});
check('own fixture', async () => {});
`, 'e2e/a.spec.ts');
  assert.deepEqual(s.tests.map(t => [[...t.groups, t.title].join(' > '), t.tags.join()]), [['Shop > buys @fast', 'shop,money,slow,fast'], ['Shop > refunds', 'shop'], ['own fixture', '']]);
  assert.ok(s.imports.has('@playwright/test'));
  assert.deepEqual(s.groups.map(g => g.line), [5]);
});

test('is not misled by strings, comments, JSX, regular expressions or helper functions', () => {
  assert.deepEqual(titles(`
// it('comment', () => {});
const s = "it('string', () => {})"; const r = /it\\('regex'/;
const el = <p title="it('attr')">Don't it('text')</p>;
function shared() { it('in a helper', () => {}); }
const also = () => { it('in another', () => {}); };
obj.it('method', () => {}); iterate('x', () => {});
it('real', () => { it('inside a test', () => {}); render(<A<string> b={1}/>); });
`, 'a.test.tsx'), ['real']);
});

test('reads TypeScript syntax and survives broken code', () => {
  assert.deepEqual(titles(`const x = <T,>(a: T) => a; enum E { A } abstract class C { declare y: string; }
it('typed', () => { const n = <number>(x as unknown); using z = open(); });`), ['typed']);
  assert.deepEqual(titles("it('fine', () => {}); let a; let a; it('twice', () => {});", 'a.test.js'), ['fine', 'twice']);
  assert.throws(() => titles("it('half', () => { const a = ; });", 'a.test.js'), SyntaxError);
});

test('turns placeholders into patterns', () => {
  const matches = (title: string, real: string) => new RegExp(`^${titlePattern(title)}$`).test(real);
  assert.ok(matches('adds %i and %i', 'adds 1 and 2'));
  assert.ok(matches('$a.b is 100%% (ok)', '7 is 100% (ok)'));
  assert.ok(matches('loop ${x.y}!', 'loop [1]!'));
  assert.ok(!matches('adds %i', 'subtracts 1'));
});

test('globs match as Jest, Vitest and Mocha mean them', () => {
  const match = (glob: string, ...files: string[]) => files.map(f => globToRegExp(glob).test(f));
  assert.deepEqual(match('**/?(*.)+(spec|test).[jt]s?(x)', 'a.test.ts', 'src/b.spec.jsx', 'test.js', 'a.tests.ts', 'contest.js'), [true, true, true, false, false]);
  assert.deepEqual(match('**/__tests__/**/*.[jt]s?(x)', '__tests__/a.js', 'x/__tests__/y/a.tsx', 'a.js'), [true, true, false]);
  assert.deepEqual(match('**/*.{test,spec}.?(c|m)[jt]s?(x)', 'a.test.mts', 'b/c.spec.js', 'a.test.json'), [true, true, false]);
  assert.deepEqual(match('./test/*.{js,cjs,mjs}', 'test/a.mjs', 'test/b/a.js'), [true, false]);
  assert.deepEqual(match('src/!(old)/a[!0-9].js', 'src/new/ab.js', 'src/old/ab.js', 'src/new/a1.js'), [true, false, false]);
});

test('reads strings from config files', () => {
  assert.deepEqual(configStrings("export default { testMatch: ['**/*.a.js', \"b\"], x: 1 }", 'testMatch'), ['**/*.a.js', 'b']);
  assert.deepEqual(configStrings('{ "spec": "test/**/*.js" }', 'spec'), ['test/**/*.js']);
  assert.deepEqual(configStrings("// testDir: 'old'\nconst c = { testDir: './e2e' };", 'testDir'), ['./e2e']);
  assert.deepEqual(configStrings('{}', 'testDir'), []);
});

test('links JavaScript locations', () => {
  assert.deepEqual(linkify('    at f (/p/my dir/a.test.ts:3:5)'), [{ text: '    at f (' }, { text: '/p/my dir/a.test.ts:3:5', file: '/p/my dir/a.test.ts', line: 3 }, { text: ')' }]);
  assert.deepEqual(stackLocations('    at file:///p/a%20b.mjs:7:1\n    at node:internal/timers:574:21\n    at C.x (test/a.js:9:2)', '/w').map(l => [l.file, l.line]), [['/p/a b.mjs', 7], [path.resolve('/w/test/a.js'), 9]]);
});

test('stack traces keep the frames of the user\'s own code', () => {
  const stack = '    at toBe (/p/a.test.js:1:2)\n    at new Promise (<anonymous>)\n    at x (/p/node_modules/jest-circus/y.js:1:1)\n    at node:internal/z:1:1';
  assert.equal(ownFrames(stack), '    at toBe (/p/a.test.js:1:2)');
  const foreign = '    at x (/p/node_modules/y.js:1:1)';
  assert.equal(ownFrames(foreign), foreign);
});

/** Lays out files in a temporary folder and tells which belong to which project. */
function layout(files: Record<string, string>) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-js-')));
  try {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    return Object.fromEntries(findJsProjects(dir).projects.map(p => [`${path.relative(dir, p.dir) || '.'}:${p.framework}${p.config ? `:${p.config}` : ''}`, p.files.map(f => path.relative(dir, f))]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('gives each file to the framework and package that runs it', () => {
  assert.deepEqual(layout({
    'package.json': '{"devDependencies":{"jest":"1"}}',
    'root.test.js': 'it("x", () => {})',
    'packages/a/package.json': '{"name":"a"}', // uses the root's Jest
    'packages/a/a.test.ts': '',
    'packages/b/package.json': '{"devDependencies":{"vitest":"1","@playwright/test":"1"}}',
    'packages/b/src/b.test.ts': '',
    'packages/b/playwright.config.ts': "export default { testDir: 'e2e' }",
    'packages/b/e2e/b.spec.ts': "import { test } from './fixtures';",
    'packages/b/e2e/fixtures.ts': "import { test } from '@playwright/test';",
    'node_modules/x/x.test.js': '', 'packages/b/dist/b.test.js': '',
    'native.test.js': "import test from 'node:test';",
  }), { '.:jest': ['packages/a/a.test.ts', 'root.test.js'], 'packages/b:playwright': ['packages/b/e2e/b.spec.ts'], 'packages/b:vitest': ['packages/b/src/b.test.ts'] });
  // Nest's default Jest settings, and Mocha options in a script.
  assert.deepEqual(layout({ 'package.json': JSON.stringify({ jest: { testRegex: '.*\\.spec\\.ts$' } }), 'src/a.spec.ts': '', 'src/a.test.ts': '', 'test/app.e2e-spec.ts': '' }), { '.:jest': ['src/a.spec.ts'] });
  assert.deepEqual(layout({ 'package.json': JSON.stringify({ devDependencies: { mocha: '1' }, scripts: { test: 'mocha --recursive "lib/**/*-check.js"' } }), 'lib/x/a-check.js': '', 'test/a.js': '' }), { '.:mocha': ['lib/x/a-check.js'] });
  assert.deepEqual(layout({ 'package.json': '{"devDependencies":{"mocha":"1"}}', '.mocharc.yml': 'spec:\n  - "spec/*.js"\n', 'spec/a.js': '', 'test/a.js': '' }), { '.:mocha': ['spec/a.js'] });
});

test('gives Playwright tests to the config that runs them', () => {
  const pw = '{"name":"app","devDependencies":{"@playwright/test":"1"}}';
  const direct = "const { test } = require('@playwright/test');";
  const fixtures = "import { test } from './fixtures';";
  // Only a named config, with names that only its testMatch tells.
  assert.deepEqual(layout({
    'package.json': pw, 'playwright.integration.config.js': "module.exports = { testDir: './checks', testMatch: '*.check.js' };",
    'checks/login.check.js': fixtures, 'checks/deep/pay.check.js': direct, 'checks/helper.js': '', 'src/a.js': '',
  }), { '.:playwright:playwright.integration.config.js': ['checks/deep/pay.check.js', 'checks/login.check.js'] });
  // Beside the standard config: the closest folder wins, then a testMatch, then the standard config. No file is in two projects.
  assert.deepEqual(layout({
    'package.json': pw,
    'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', testIgnore: /ignored/ });",
    'playwright.integration.config.ts': "import base from './playwright.config';\nexport default { ...base, testDir: './tests/integration' };",
    'playwright.smoke.config.ts': "import { defineConfig } from '@playwright/test';\nimport base from './playwright.config.js';\nexport default defineConfig(base, { testMatch: [/.*\\.smoke\\.spec\\.ts/] });",
    'playwright.ci.config.ts': "import base from './playwright.config';\nexport default { ...base, workers: 1 } satisfies object;",
    'tests/a.spec.ts': fixtures, 'tests/b.smoke.spec.ts': fixtures, 'tests/ignored.spec.ts': fixtures, 'tests/integration/c.spec.ts': fixtures,
  }), {
    '.:playwright': ['tests/a.spec.ts'], '.:playwright:playwright.smoke.config.ts': ['tests/b.smoke.spec.ts'],
    '.:playwright:playwright.integration.config.ts': ['tests/integration/c.spec.ts'],
  });
  // Projects with patterns of their own add to the others; a folder may be built from parts or have a fallback.
  assert.deepEqual(layout({
    'package.json': pw,
    'playwright.config.ts': "import path from 'path';\nconst root = path.join(__dirname, 'e2e');\nexport default { testDir: process.env.DIR || root, projects: [{ name: 'setup', testMatch: /.*\\.setup\\.ts/ }, { name: 'web', dependencies: ['setup'] }, ...more()] };",
    'e2e/auth.setup.ts': fixtures, 'e2e/a.spec.ts': fixtures, 'other/b.spec.ts': fixtures,
  }), { '.:playwright': ['e2e/a.spec.ts', 'e2e/auth.setup.ts'] });
  // A config in a folder of its own must be named in runs.
  assert.deepEqual(layout({ 'package.json': pw, 'e2e/playwright.config.js': 'module.exports = {};', 'e2e/a.spec.js': fixtures }), { '.:playwright:e2e/playwright.config.js': ['e2e/a.spec.js'] });
  // Configs that import each other, or cannot be read, fall back to the defaults. Component tests have another runner.
  assert.deepEqual(layout({ 'package.json': pw, 'playwright.config.js': "module.exports = require('./b');", 'b.js': "module.exports = { ...require('./playwright.config') };", 'a.spec.js': direct }), { '.:playwright': ['a.spec.js'] });
  assert.deepEqual(layout({ 'package.json': pw, 'playwright.config.js': 'module.exports = {{{', 'a.spec.js': direct }), { '.:playwright': ['a.spec.js'] });
  assert.deepEqual(['playwright.config.ts', 'playwright.a.b.config.js', 'playwright-e2e.config.mjs', 'playwright.config.ci.ts', 'playwright-ct.config.ts', 'playwright.config.test.ts', 'my.config.ts'].map(n => playwrightConfig.test(n)), [true, true, true, true, false, false, false]);
});

test('a Playwright config without a folder leaves unit tests to their framework', () => {
  assert.deepEqual(layout({
    'package.json': '{"devDependencies":{"jest":"1","@playwright/test":"1"}}', 'playwright.integration.config.js': 'module.exports = { workers: 1 };',
    'src/a.test.js': "const a = require('./a');\ntest('a', () => {});", 'e2e/b.spec.js': "const { test } = require('./fixtures');",
  }), { '.:jest': ['src/a.test.js'], '.:playwright:playwright.integration.config.js': ['e2e/b.spec.js'] });
});

const skip = !!process.env.TESTELLIGENT_SKIP_JAVASCRIPT && 'TESTELLIGENT_SKIP_JAVASCRIPT is set';
let root = '';
before(() => { if (!skip) root = javascriptSamples(); });

/** Scans a sample into a model, runs it and stores the results. */
async function run(name: string, o: { config?: string; env?: Record<string, string>; only?: (t: TestInfo) => boolean } = {}) {
  const project = findJsProjects(root).projects.find(p => path.basename(p.dir) === name && p.config === o.config)!;
  const scan = javascriptAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
  const model = new TestModel();
  model.setProject(project, scan.tests, scan.classes);
  const tests = model.allTests().filter(o.only ?? (() => true));
  const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-js-')));
  const live: LiveResult[] = [];
  const output: string[] = [];
  try {
    const r = await javascriptAdapter.run(project, {
      tests, selectors: o.only ? [] as Selector[] : undefined, resultsDir, debug: false, env: o.env ?? {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
      settings: <T>(_: string, fallback: T) => fallback, onOutput: l => output.push(l), onLive: l => live.push(l), startDebugging: async () => { throw new Error('not in unit tests'); },
    });
    model.applyResults(project.path, r.results, tests);
    const find = (title: string) => { const t = model.allTests().find(x => x.method === title); assert.ok(t, title); return t; };
    const cases = (title: string) => model.state(find(title).id).results.map(x => `${caseLabel(x.name, find(title))} ${x.outcome}`);
    const summary = Object.fromEntries(model.allTests().map(t => [t.method, model.state(t.id).status]));
    return { model, r, live, output: output.join('\n'), summary, cases, first: (title: string) => model.state(find(title).id).results[0] };
  } finally {
    fs.rmSync(resultsDir, { recursive: true, force: true });
  }
}
const noStrangers = (m: TestModel) => assert.deepEqual(m.allTests().filter(t => t.fromResults).map(t => t.id), [], 'every result matched a test found in source');

test('runs the Jest sample', { skip }, async () => {
  const { model, summary, cases, first, output, r } = await run('jest-app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(summary, {
    'isn\'t confused by JSX-like text': 'passed', adds: 'passed', fails: 'failed', skipped: 'skipped', 'adds %i and %i': 'failed', 'table row $a plus $b': 'passed',
    'keeps 1.5': 'passed', 'reads the environment': 'passed', 'loop ${n}': 'passed', 'write more': 'skipped' }, output);
  assert.deepEqual(cases('adds %i and %i'), ['adds 1 and 2 passed', 'adds 2 and 2 failed']);
  assert.deepEqual(cases('loop ${n}'), ['loop 1 passed', 'loop 2 passed']);
  assert.deepEqual(cases('isn\'t confused by JSX-like text'), ['small widget › isn\'t confused by JSX-like text passed', 'large widget › isn\'t confused by JSX-like text passed']);
  assert.equal(first('adds').stdout, 'adding 2 and 2');
  assert.match(first('fails').message!, /Expected: 5\nReceived: 4$/);
  assert.deepEqual(stackLocations(first('fails').stackTrace!).map(l => [path.basename(l.file), l.line])[0], ['calculator.test.js', 8]);
  assert.deepEqual(r.messages, []);
});

test('runs the Vitest sample', { skip }, async () => {
  const { model, summary, cases, first, output } = await run('vitest-app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(summary, { adds: 'passed', fails: 'failed', skipped: 'skipped', 'adds $a and $b': 'failed', works: 'passed', 'reads the environment': 'passed' }, output);
  assert.deepEqual(cases('adds $a and $b'), ['adds 1 and 2 passed', 'adds 2 and 2 failed']);
  assert.equal(first('adds').stdout, 'adding 2 and 2');
});

test('runs the Mocha sample, and tells which tests a broken hook stopped', { skip }, async () => {
  const { model, summary, cases, first, output } = await run('mocha-app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(summary, { adds: 'passed', fails: 'failed', skipped: 'skipped', 'adds ${a} and ${b}': 'failed', 'never runs': 'failed', 'reads the environment': 'passed', 'runs TypeScript': 'passed' }, output);
  assert.deepEqual(cases('adds ${a} and ${b}'), ['adds 1 and 2 passed', 'adds 2 and 2 failed']);
  assert.equal(first('adds').stdout, 'adding 2 and 2');
  assert.match(first('never runs').message!, /"before each" hook.*hook broke/);
});

test('runs the Playwright sample, with one case per browser project', { skip }, async () => {
  const { model, summary, cases, first, output } = await run('playwright-app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(summary, { adds: 'passed', fails: 'failed', skipped: 'skipped', 'reads the environment': 'passed' }, output);
  assert.deepEqual(cases('adds').sort(), ['adds [one] passed', 'adds [two] passed']);
  assert.equal(first('adds').stdout, 'adding 2 and 2');
  assert.deepEqual(model.allTests().find(t => t.method === 'adds')!.categories, ['fast']);
});

test('runs tests of a named Playwright config with that config', { skip }, async () => {
  const projects = findJsProjects(root).projects.filter(p => path.basename(p.dir) === 'playwright-app');
  assert.deepEqual(projects.map(p => [p.name, p.config, path.basename(p.file!)]), [['playwright-app (playwright)', undefined, 'package.json'], ['playwright-app (playwright: integration)', 'playwright.integration.config.js', 'playwright.integration.config.js']]);
  const named = 'playwright.integration.config.js';
  const all = await run('playwright-app', { config: named });
  noStrangers(all.model);
  assert.deepEqual(all.summary, { 'uses the integration config': 'passed', 'fails here too': 'failed' }, all.output);
  const { r, output } = await run('playwright-app', { config: named, only: t => t.method === 'uses the integration config' });
  assert.deepEqual(r.results.map(x => [x.method, x.outcome]), [['uses the integration config', 'passed']], output);
  // Both configs use one results folder, so they take turns.
  const key = javascriptAdapter.runTogether!.key;
  assert.equal(key(projects[0]), key(projects[1]));
  const others = findJsProjects(root).projects.filter(p => p.framework !== 'playwright').map(key);
  assert.equal(new Set([...others, key(projects[0])]).size, others.length + 1);
});

test('runs the Cucumber.js sample and matches every example row', { skip }, async () => {
  const { model, cases, first, output } = await run('cucumber-app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(Object.fromEntries(model.allTests().map(t => [t.title, model.state(t.id).status])), {
    'Add two numbers': 'passed', 'Adding goes wrong': 'failed', 'Not ready yet': 'skipped', 'Add <a> and <b>': 'failed', 'Reads the environment': 'passed' }, output);
  assert.deepEqual(cases('Add <a> and <b>'), ['a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed', 'a: -1, b: -2, sum: -3 passed']);
  assert.match(first('Adding goes wrong').message!, /^Then the result should be 5\nExpected values to be strictly equal/);
  assert.match(first('Adding goes wrong').stdout!, /When the two numbers are added \.\.\. passed\nThen the result should be 5 \.\.\. failed/);
});

for (const [app, title, count] of [['jest-app', 'adds %i and %i', 2], ['vitest-app', 'adds $a and $b', 2], ['mocha-app', 'adds ${a} and ${b}', 2], ['playwright-app', 'adds', 2], ['cucumber-app', 'Add <a> and <b>', 3]] as const) {
  test(`runs only the chosen tests of ${app}`, { skip }, async () => {
    const { r, live, output } = await run(app, { only: t => t.method === title });
    assert.equal(r.results.length, count, output);
    assert.ok(r.results.every(x => x.method === title && x.outcome !== 'skipped'), JSON.stringify(r.results));
    assert.equal(live.length, count);
    const other = app === 'cucumber-app' ? 'Add two numbers' : 'reads the environment';
    assert.deepEqual((await run(app, { only: t => t.method === other })).r.results.map(x => x.method), Array(app === 'playwright-app' ? 2 : 1).fill(other));
  });
}

test('name filters are exact and give up when too long', () => {
  const t = (classPath: string[], method: string, parameterized = false) => ({ classPath, method, parameterized }) as TestInfo;
  const filter = new RegExp(nameFilter([t(['A (b)'], 'c'), t([], 'row %i', true)])!);
  assert.deepEqual(['A (b) c', 'A (b) cd', 'row 12', 'x row 1'].map(n => filter.test(n)), [true, false, true, false]);
  assert.equal(nameFilter([t([], 'x'.repeat(50))], ' ', 20), undefined);
});

test('explains missing packages and files that do not load', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(root, 'broken-'));
  const attempt = async (framework: string, source: string, dependency = framework) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'broken', devDependencies: { [dependency]: '1' } }));
    fs.writeFileSync(path.join(dir, 'a.test.js'), source);
    const project = findJsProjects(dir).projects[0];
    const scan = javascriptAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
    const model = new TestModel();
    model.setProject(project, scan.tests, scan.classes);
    const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-js-'));
    try {
      return (await javascriptAdapter.run(project, { tests: model.allTests(), selectors: undefined, resultsDir, debug: false, env: {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
        settings: <T>(_: string, fallback: T) => fallback, onOutput: () => {}, onLive: () => {}, startDebugging: async () => { throw new Error(); } })).results.map(x => [x.method, x.outcome, x.message]);
    } finally { fs.rmSync(resultsDir, { recursive: true, force: true }); }
  };
  try {
    for (const framework of ['jest', 'vitest']) {
      const [[method, outcome, message]] = await attempt(framework, `${framework === 'vitest' ? "import { it } from 'vitest';\nimport './nowhere';" : "require('./nowhere');"}\nit('x', () => {});`);
      assert.deepEqual([method, outcome], ['x', 'failed']);
      assert.match(message!, /a\.test\.js could not be loaded\.\n.*nowhere/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-bare-')));
  try {
    fs.writeFileSync(path.join(bare, 'package.json'), '{"name":"bare","devDependencies":{"jest":"1"}}');
    fs.writeFileSync(path.join(bare, 'a.test.js'), "it('x', () => {});");
    const project = findJsProjects(bare).projects[0];
    await assert.rejects(javascriptAdapter.run(project, { tests: [], selectors: undefined, resultsDir: bare } as any), /Jest is not installed for bare/);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});
