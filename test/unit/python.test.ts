import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RunContext, Selector } from '../../src/languages/adapter';
import { linkify, stackLocations } from '../../src/links';
import { caseLabel, TestModel, type TestInfo } from '../../src/model';
import { pythonAdapter } from '../../src/python/adapter';
import { findPythonProjects, settingWords } from '../../src/python/projects';
import { logicalLines, pytestBddName, scanPython } from '../../src/python/scan';
import type { LiveResult } from '../../src/results';
import { testPython } from '../helpers/python';

const root = path.resolve(__dirname, '../../../test/fixtures/Python');
const skip = !!process.env.TESTELLIGENT_SKIP_PYTHON && 'TESTELLIGENT_SKIP_PYTHON is set';
let python = '';
before(() => { if (!skip) python = testPython(); });

const names = (source: string, unittestOnly = false) => scanPython(source, unittestOnly).tests.map(t => [...t.classPath, t.name].join('.'));

test('splits Python into statements, across brackets, strings and comments', () => {
  const l = logicalLines('x = f(1, # one\n  "a\\"b", \'\'\'two\nlines\'\'\')\nif x:\n\ty = r"\\d" \\\n  + "z"\n# end\n');
  assert.deepEqual(l.map(x => [x.line, x.indent, x.text.replace(/\s+/g, ' '), x.strings]), [
    [0, 0, 'x = f(1, "0", "1")', ['a"b', 'two\nlines']], [3, 0, 'if x:', []], [4, 8, 'y = "0" + "1"', ['\\d', 'z']]]);
});

test('finds pytest functions and classes, marks and parameters', () => {
  const s = scanPython(`
import pytest
pytestmark = [pytest.mark.db]
def test_a(): pass
@pytest.mark.slow
@pytest.mark.parametrize(
    "x", [1, 2])
async def test_b(x):
    def test_inner(): pass
@pytest.fixture
def test_data(): return 1
def helper():
    class TestHidden:
        def test_no(self): pass
class TestBox:
    """def test_doc(): pass"""
    pytestmark = pytest.mark.ui
    @pytest.mark.skipif(True, reason="def test_x():")
    def test_c(self): pass
    class TestLid:
        def test_d(self): pass
class Other:
    def test_e(self): pass
class TestWithInit:
    def __init__(self): pass
    def test_f(self): pass
if True:
    def test_g(): pass
`);
  assert.deepEqual(s.tests.map(t => [[...t.classPath, t.name].join('.'), t.marks.join(), t.parameterized]), [
    ['test_a', 'db', false], ['test_b', 'db,slow', true], ['TestBox.test_c', 'db,ui', false], ['TestBox.TestLid.test_d', 'db,ui', false], ['test_g', 'db', false]]);
  assert.deepEqual(s.classes.map(c => c.classPath.join('.')), ['TestBox', 'TestBox.TestLid']);
  assert.equal(s.tests[0].line, 3);
  assert.equal(s.tests[1].line, 7);
});

test('finds unittest cases, also through a base class in the same file', () => {
  const source = 'import unittest\nclass Base(unittest.TestCase):\n  def test_a(self): pass\nclass B(Base):\n  def test_b(self): pass\nclass TestC:\n  def test_c(self): pass\ndef test_d(): pass\n';
  assert.deepEqual(names(source, true), ['Base.test_a', 'B.test_b']);
  assert.deepEqual(names(source), ['Base.test_a', 'B.test_b', 'TestC.test_c', 'test_d']);
});

test('names pytest-bdd tests and reads its calls', () => {
  assert.equal(pytestBddName('Add <a> and <b>'), 'test_add_a_and_b');
  assert.equal(pytestBddName('2.5 rounds to 2'), 'test_rounds_to_2');
  const s = scanPython('from pytest_bdd import scenarios, scenario\nscenarios("a.feature", "dir", features_base_dir="x")\n@scenario("b.feature", "It\'s fine")\ndef test_mine():\n  pass\n');
  assert.deepEqual(s.bdd, { scenarios: [['a.feature', 'dir']], bound: [{ feature: 'b.feature', title: "It's fine", test: 'test_mine' }] });
});

test('reads lists from ini and TOML settings', () => {
  assert.deepEqual(settingWords('testpaths = tests integration\n', 'testpaths'), ['tests', 'integration']);
  assert.deepEqual(settingWords('testpaths =\n    tests\n    more\nother = 1', 'testpaths'), ['tests', 'more']);
  assert.deepEqual(settingWords('testpaths = [\n  "tests", # a\n  \'more\',\n]', 'testpaths'), ['tests', 'more']);
  assert.deepEqual(settingWords('x = 1', 'testpaths'), []);
});

test('finds the sample projects and their frameworks', () => {
  const { projects } = findPythonProjects(root);
  assert.deepEqual(projects.map(p => [p.name, p.framework, path.relative(root, p.dir), p.bdd]), [
    ['pytest-app', 'pytest', 'pytest_app', undefined], ['pytest_bdd_app', 'pytest', 'pytest_bdd_app', 'pytest-bdd'],
    ['unittest_app', 'unittest', 'unittest_app', undefined], ['behave_app', 'behave', 'behave_app', 'behave']]);
  assert.ok(projects.every(p => p.fileNamespaces));
  assert.equal(findPythonProjects(root, 'unittest').projects[0].framework, 'unittest');
});

test('links Python locations, relative ones from the project', () => {
  assert.deepEqual(linkify('  File "/p/my tests/a.py", line 3, in test_x'), [
    { text: '  File ' }, { text: '"/p/my tests/a.py", line 3', file: '/p/my tests/a.py', line: 3 }, { text: ', in test_x' }]);
  assert.deepEqual(stackLocations('tests/test_a.py:13: AssertionError\nat 10:30', '/p'), [{ file: path.resolve('/p/tests/test_a.py'), line: 13 }]);
});

/** Scans a sample into a model, runs it and stores the results. */
async function run(name: string, o: { env?: Record<string, string>; only?: (t: TestInfo) => boolean; settings?: Record<string, unknown>; signal?: AbortSignal } = {}) {
  const project = findPythonProjects(root).projects.find(p => path.basename(p.dir) === name)!;
  const scan = pythonAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
  const model = new TestModel();
  model.setProject(project, scan.tests, scan.classes);
  const tests = model.allTests().filter(o.only ?? (() => true));
  const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-py-')));
  const live: LiveResult[] = [];
  const output: string[] = [];
  const settings: Record<string, unknown> = { 'python.interpreterPath': python, ...o.settings };
  const context: RunContext = {
    tests, selectors: o.only ? [] as Selector[] : undefined, resultsDir, debug: false, env: { PYTHONDONTWRITEBYTECODE: '1', ...o.env },
    resources: path.resolve(__dirname, '../../../resources'), signal: o.signal ?? new AbortController().signal,
    settings: <T>(key: string, fallback: T) => (settings[key] ?? fallback) as T,
    onOutput: l => output.push(l), onLive: l => live.push(l), startDebugging: async () => { throw new Error('not in unit tests'); },
  };
  try {
    const r = await pythonAdapter.run(project, context);
    model.applyResults(project.path, r.results, tests);
    const state = (method: string) => model.state(model.allTests().find(t => t.method === method || t.title === method)!.id);
    const summary = Object.fromEntries(model.allTests().map(t => [t.title ?? t.method, model.state(t.id).status]));
    return { model, r, live, output: output.join('\n'), state, summary };
  } finally {
    fs.rmSync(resultsDir, { recursive: true, force: true });
  }
}

const noStrangers = (m: TestModel) => assert.deepEqual(m.allTests().filter(t => t.fromResults).map(t => t.id), [], 'every result matched a test found in source');

test('runs the pytest sample', { skip }, async () => {
  const { model, r, live, state, summary, output } = await run('pytest_app', { env: { TESTELLIGENT_SAMPLE: 'on' } });
  noStrangers(model);
  assert.deepEqual(summary, {
    test_equal: 'passed', test_adds: 'passed', test_fails: 'failed', test_skipped: 'skipped', test_adds_many: 'failed', test_reads_environment: 'passed',
    test_opens: 'passed', test_lifts: 'passed', test_setup_error: 'failed' }, output);
  assert.equal(state('test_adds').results[0].stdout, 'adding 2 and 2');
  assert.deepEqual(state('test_adds_many').results.map(x => [x.name, x.outcome]), [['test_adds_many[1-2-3]', 'passed'], ['test_adds_many[2-2-5]', 'failed']]);
  assert.equal(state('test_skipped').results[0].message, 'Not ready');
  assert.match(state('test_fails').results[0].message!, /assert \(2 \+ 2\) == 5|assert 4 == 5/);
  assert.deepEqual(stackLocations(state('test_fails').results[0].stackTrace!, '/p').map(l => [path.basename(l.file), l.line]), [['test_calculator.py', 13]]);
  assert.match(state('test_setup_error').results[0].message!, /^Error in setup: RuntimeError: fixture broke/);
  assert.equal(live.length, r.results.length);
  assert.ok(model.allTests().find(t => t.method === 'test_equal')!.categories.includes('slow'), 'module marks count');
});

test('runs only the chosen pytest tests', { skip }, async () => {
  const { r } = await run('pytest_app', { only: t => t.method === 'test_adds_many' || t.method === 'test_lifts' });
  assert.deepEqual(r.results.map(x => x.displayName), ['test_adds_many[1-2-3]', 'test_adds_many[2-2-5]', 'test_lifts']);
});

test('runs the unittest sample, with one case per subtest', { skip }, async () => {
  const { model, state, summary, output } = await run('unittest_app');
  noStrangers(model);
  assert.deepEqual(summary, { test_adds: 'passed', test_fails: 'failed', test_skipped: 'skipped', test_sub_tests: 'failed', test_reads_environment: 'failed', test_waits: 'passed' }, output);
  assert.deepEqual(state('test_sub_tests').results.map(x => [x.name, x.outcome]), [['test_sub_tests (total=3)', 'passed'], ['test_sub_tests (total=5)', 'failed']]);
  assert.equal(state('test_adds').results[0].stdout, 'adding 2 and 2');
  assert.equal(state('test_fails').results[0].message, 'AssertionError: 4 != 5');
  const one = await run('unittest_app', { only: t => t.method === 'test_waits' });
  assert.deepEqual(one.r.results.map(x => x.method), ['test_waits']);
});

for (const app of ['pytest_bdd_app', 'behave_app']) {
  test(`runs the scenarios of ${app} and matches every example row`, { skip }, async () => {
    const { model, state, summary, output } = await run(app, { env: { TESTELLIGENT_SAMPLE: 'on' } });
    noStrangers(model);
    const behave = app === 'behave_app';
    assert.deepEqual(summary, {
      'Add two numbers': 'passed', 'Adding goes wrong': 'failed', 'Not ready yet': behave ? 'skipped' : 'passed', 'Add <a> and <b>': 'failed', 'Reads the environment': 'passed',
      ...(behave ? {} : { '2.5 rounds to 2': 'passed' }) }, output);
    const outline = model.allTests().find(t => t.title === 'Add <a> and <b>')!;
    assert.deepEqual(state('Add <a> and <b>').results.map(x => `${caseLabel(x.name, outline)} ${x.outcome}`), ['a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed', 'a: -1, b: -2, sum: -3 passed']);
    assert.match(outline.file!, /calculator\.feature$/);
    assert.equal(outline.line, 24);
    assert.match(state('Adding goes wrong').results[0].stackTrace!, /_steps\.py|test_calculator\.py/);
    if (behave) assert.match(state('Adding goes wrong').results[0].message!, /^Then the result should be 5\n.*expected 5 but got 4/);

    const only = await run(app, { only: t => t.title === 'Add <a> and <b>' });
    assert.equal(only.r.results.length, 3);
    assert.ok(only.r.results.every(x => x.outcome !== 'skipped'));
  });
}

test('explains a missing pytest and a file that does not load', { skip }, async () => {
  const bare = path.join(os.tmpdir(), `testelligent-bare-${process.pid}`);
  const { execFileSync } = await import('node:child_process');
  execFileSync(python, ['-m', 'venv', '--without-pip', bare]);
  try {
    await assert.rejects(run('pytest_app', { settings: { 'python.interpreterPath': path.join(bare, 'bin', 'python') } }), /pytest is not installed for .*python\.interpreterPath/);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
  await assert.rejects(run('pytest_app', { settings: { 'python.interpreterPath': '/nowhere/python' } }), /Could not start \/nowhere\/python/);

  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-broken-')));
  try {
    for (const framework of ['pytest', 'unittest'] as const) {
      fs.writeFileSync(path.join(dir, 'test_broken.py'), 'import unittest\nimport nowhere_to_be_found\nclass T(unittest.TestCase):\n  def test_x(self): pass\n');
      const project = findPythonProjects(dir, framework).projects[0];
      const scan = pythonAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
      const model = new TestModel();
      model.setProject(project, scan.tests, scan.classes);
      const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-py-'));
      const r = await pythonAdapter.run(project, {
        tests: model.allTests(), selectors: undefined, resultsDir, debug: false, env: {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
        settings: <T>(key: string, fallback: T) => (key === 'python.interpreterPath' ? python : fallback) as T, onOutput: () => {}, onLive: () => {}, startDebugging: async () => { throw new Error(); },
      });
      assert.deepEqual(r.results.map(x => [x.method, x.outcome, x.message]), [['test_x', 'failed', 'test_broken.py could not be loaded.']], framework);
      assert.match(r.results[0].stackTrace!, /nowhere_to_be_found/);
      fs.rmSync(resultsDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
