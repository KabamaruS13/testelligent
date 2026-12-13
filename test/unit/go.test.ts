import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findGoProjects, goAdapter, goInvocations, GoResults, type GoProject } from '../../src/go/adapter';
import { godogFeatureFiles, pickleName, rewrite, SubtestNames, tagsMatch } from '../../src/go/godog';
import { blank, scanGo, settleSuites } from '../../src/go/scan';
import type { RunContext } from '../../src/languages/adapter';
import { linkify, stackLocations } from '../../src/links';
import { caseLabel, TestModel, type TestInfo } from '../../src/model';

const fixtures = path.resolve(__dirname, '../../../test/fixtures/Go');
const read = (f: string) => fs.readFileSync(f, 'utf8');

test('blanks comments and strings but keeps offsets', () => {
  const src = 'a := "x//y" // c\nb := `raw\nfunc TestNo(t *testing.T) {}` /* d\n */ \'}\'';
  const b = blank(src);
  assert.equal(b.length, src.length);
  assert.equal(b.split('\n').length, src.split('\n').length);
  assert.doesNotMatch(b, /TestNo|x\/\/y|\bc\b|\bd\b/);
});

test('finds the sample tests, suites and godog runners', () => {
  const calc = scanGo(read(path.join(fixtures, 'Calculator/calc_test.go')));
  assert.deepEqual(calc.tests.map(t => `${t.kind} ${t.name}${t.subtests ? ' *' : ''} @${t.line}`), [
    'test TestAdds @8', 'test TestFails @14', 'test TestSkipped @19', 'test TestAddsMany * @23', 'test TestReadsEnvironment @40', 'example ExampleAdd @47', 'fuzz FuzzAdd * @52']);
  const suite = scanGo(read(path.join(fixtures, 'Calculator/suite_test.go')));
  assert.deepEqual(suite.runners, [{ test: 'TestMathSuite', type: 'MathSuite' }]);
  const settled = settleSuites([calc, suite]);
  assert.deepEqual(settled.suites.map(s => [s.type, s.runner, s.line, s.methods.map(m => m.name + (m.subtests ? ' *' : ''))]), [['MathSuite', 'TestMathSuite', 8, ['TestAddsOne', 'TestFailsInSuite', 'TestSubtests *']]]);
  assert.deepEqual([...settled.runnerTests], ['TestMathSuite']);
  const shop = scanGo(read(path.join(fixtures, 'Shop/shop_test.go')));
  assert.deepEqual(shop.godog, [{ test: 'TestFeatures', paths: ['features'] }]);
});

test('reads tricky Go', () => {
  const s = scanGo(`package x

import tt "testing"

// func TestInComment(t *testing.T) {}
var s = "func TestInString(t *testing.T) {}"
var r = \`
func TestInRaw(t *testing.T) {}
\`

func TestMain(m *tt.M) {}
func Testlower(t *tt.T) {}
func Test(t *tt.T) {}
func Test_underscore(t *tt.T) { t.Run("x", func(t *tt.T) {}) }
func TestReturns(t *tt.T) (err interface{ Error() string }) { return nil }
func TestGeneric[T any](t *tt.T) {}
func TestWrongParams(t *tt.T, x int) {}
func TestNoBody(t *tt.T)
func ExampleNoOutput() {}
func Example_suffix() {
	// unordered output: 1
}
func BenchmarkX(b *tt.B) {}
func helper() { func() {}() }

type (
	Base struct{ suite.Suite }
	Derived struct {
		Base
		name string \`json:"name"\`
	}
)

func (b *Base) TestInBase() {}
func (d Derived) TestOwn() {}
func (d *Derived) TestWithArgs(x int) {}
func (d *Derived) Helper() {}

func TestDerived(t *tt.T) {
	s := &Derived{name: "x"}
	suite.Run(t, s)
}
`);
  assert.deepEqual(s.tests.map(t => `${t.kind} ${t.name}${t.subtests ? ' *' : ''}`), ['test Test', 'test Test_underscore *', 'test TestReturns', 'example Example_suffix', 'test TestDerived *']);
  assert.deepEqual(s.structs.map(x => [x.name, x.embeds]), [['Base', ['suite.Suite']], ['Derived', ['Base']]]);
  const settled = settleSuites([s]);
  assert.deepEqual(settled.suites.map(x => [x.type, x.runner, x.methods.map(m => m.name)]), [['Derived', 'TestDerived', ['TestInBase', 'TestOwn']]]);
});

test('names subtests as Go does', () => {
  assert.equal(rewrite('Add 1 and\t2'), 'Add_1_and_2');
  assert.equal(rewrite('a\u0007b'), 'a\\ab');
  const names = new SubtestNames();
  assert.deepEqual(['a b', 'a b', 'x', 'a b', 'a_b#01', ''].map(n => names.unique(n)), ['a_b', 'a_b#01', 'x', 'a_b#02', 'a_b#01#01', '#00']);
  assert.equal(pickleName({ title: 'Add <a> and <b>', header: ['a', 'b'] }, { values: ['1', '2'], line: 0, tags: [], pickle: 0 }), 'Add 1 and 2');
  assert.ok(tagsMatch('@slow,@fast', ['slow']));
  assert.ok(!tagsMatch('~@slow', ['@slow']));
  assert.ok(tagsMatch('@a && ~@b', ['a']));
  assert.deepEqual(godogFeatureFiles(path.join(fixtures, 'Shop'), ['features', 'features/sub/nested.feature']).map(f => path.relative(fixtures, f)), ['Shop/features/calculator.feature', 'Shop/features/sub/nested.feature']);
});

function load(dir: string) {
  const [project] = findGoProjects(dir).projects;
  const scan = goAdapter.scan(project, { projectDirs: [], read });
  const model = new TestModel();
  model.setProject(project, scan.tests, scan.classes);
  return { project, scan, model };
}

test('lists the modules, packages, suites and scenarios', () => {
  assert.deepEqual(findGoProjects(fixtures).projects.map(p => [p.name, p.module, path.relative(fixtures, p.dir)]), [['calculator', 'example.com/calculator', 'Calculator'], ['shop', 'example.com/shop', 'Shop']]);
  const calc = load(path.join(fixtures, 'Calculator'));
  assert.equal(calc.project.framework, 'go test, testify');
  assert.deepEqual(calc.model.allTests().map(t => `${t.className} ${t.method}`), [
    'example.com/calculator TestAdds', 'example.com/calculator TestFails', 'example.com/calculator TestSkipped', 'example.com/calculator TestAddsMany',
    'example.com/calculator TestReadsEnvironment', 'example.com/calculator ExampleAdd', 'example.com/calculator FuzzAdd',
    'example.com/calculator.MathSuite TestAddsOne', 'example.com/calculator.MathSuite TestFailsInSuite', 'example.com/calculator.MathSuite TestSubtests',
    'example.com/calculator/strs TestUpper', 'example.com/calculator/strs TestPanics']);
  const shop = load(path.join(fixtures, 'Shop'));
  assert.equal(shop.project.framework, 'go test, godog');
  assert.equal(shop.project.bdd, 'godog');
  assert.deepEqual(shop.model.allTests().map(t => `${t.namespace} | ${t.classPath.join('.')} | ${t.title ?? t.method} | ${t.runId}`), [
    'example.com/shop |  | TestPlain | {"pkg":"example.com/shop","test":"TestPlain"}',
    'features | Calculator | Add two numbers | {"pkg":"example.com/shop","test":"TestFeatures","subs":["Add_two_numbers"]}',
    'features | Calculator | Wrong sum | {"pkg":"example.com/shop","test":"TestFeatures","subs":["Wrong_sum"]}',
    'features | Calculator | Add <a> and <b> | {"pkg":"example.com/shop","test":"TestFeatures","subs":["Add_1_and_2","Add_2_and_2"]}',
    'features | Calculator | Reads the environment | {"pkg":"example.com/shop","test":"TestFeatures","subs":["Reads_the_environment"]}',
    'features/sub | Nested | Add two numbers | {"pkg":"example.com/shop","test":"TestFeatures","subs":["Add_two_numbers#01"]}']);
});

test('plans go test runs for chosen tests', () => {
  const { project, model } = load(path.join(fixtures, 'Calculator'));
  const shop = load(path.join(fixtures, 'Shop'));
  const plan = (m: TestModel, p: GoProject, pick: (t: TestInfo) => boolean) => { const tests = m.allTests().filter(pick); return goInvocations({ tests, selectors: m.selectors(p.path, tests) }); };
  assert.deepEqual(goInvocations({ tests: model.allTests(), selectors: undefined }), [{ packages: ['./...'] }]);
  assert.deepEqual(plan(model, project, t => ['TestAdds', 'TestFails', 'TestUpper'].includes(t.method)), [{ run: '^(TestAdds|TestFails)$', packages: ['example.com/calculator'] }, { run: '^TestUpper$', packages: ['example.com/calculator/strs'] }]);
  assert.deepEqual(plan(model, project, t => ['TestAdds', 'TestAddsOne'].includes(t.method)), [{ run: '^TestAdds$', packages: ['example.com/calculator'] }, { run: '^TestMathSuite$/^TestAddsOne$', packages: ['example.com/calculator'] }]);
  assert.deepEqual(plan(shop.model, shop.project, t => t.title === 'Add <a> and <b>' || t.namespace === 'features/sub'), [{ run: '^TestFeatures$/^(Add_1_and_2|Add_2_and_2|Add_two_numbers#01)$', packages: ['example.com/shop'] }]);
  assert.deepEqual(goInvocations({ tests: [{ ...shop.model.allTests()[1], runId: JSON.stringify({ pkg: 'p', test: 'T', subs: ['a/b', 'c'] }) }], selectors: [] }), [{ run: '^T$/^c$', packages: ['p'] }, { run: '^T$/^a$/^b$', packages: ['p'] }]);
});

test('reads output of older Go versions, without output types', () => {
  const { project, model } = load(path.join(fixtures, 'Calculator'));
  const results = new GoResults(model.allTests(), project, () => {});
  const pkg = 'example.com/calculator';
  const ev = (Action: string, Test?: string, Output?: string, Elapsed?: number) => results.event({ Action, Package: pkg, Test, Output, Elapsed });
  ev('run', 'TestFails'); ev('output', 'TestFails', '=== RUN   TestFails\n'); ev('output', 'TestFails', 'printed\n'); ev('output', 'TestFails', '    calc_test.go:17: got 2, want 3\n');
  ev('output', 'TestFails', '        more\n'); ev('output', 'TestFails', '--- FAIL: TestFails (0.01s)\n'); ev('fail', 'TestFails', undefined, 0.01);
  ev('run', 'TestSkipped'); ev('output', 'TestSkipped', '    calc_test.go:20: Not ready\n'); ev('output', 'TestSkipped', '--- SKIP: TestSkipped (0.00s)\n'); ev('skip', 'TestSkipped', undefined, 0);
  results.text('# example.com/calculator');
  results.text('./calc_test.go:5:2: undefined: x');
  assert.deepEqual(results.results.map(r => [r.method, r.outcome, r.message, r.stackTrace, r.stdout, r.durationMs]), [
    ['TestFails', 'failed', 'got 2, want 3\nmore', `at ${path.join(fixtures, 'Calculator/calc_test.go')}:17`, 'printed', 10],
    ['TestSkipped', 'skipped', 'Not ready', undefined, 'calc_test.go:20: Not ready', 0]]);
  assert.deepEqual(results.compileErrors(), [`${path.join(fixtures, 'Calculator/calc_test.go')}:5:2: error: undefined: x`]);
});

const skip = !!process.env.TESTELLIGENT_SKIP_GO && 'TESTELLIGENT_SKIP_GO is set';

async function run(dir: string, o: { env?: Record<string, string>; only?: (t: TestInfo) => boolean } = {}) {
  const { project, model } = load(dir);
  const tests = model.allTests().filter(o.only ?? (() => true));
  const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-go-')));
  const output: string[] = [];
  let live = 0;
  try {
    const r = await goAdapter.run(project, {
      tests, selectors: o.only ? model.selectors(project.path, tests) : undefined, resultsDir, debug: false, env: o.env ?? {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
      settings: <T>(key: string, fallback: T) => (key === 'go.testArguments' ? ['-count=1'] as T : fallback), onOutput: l => output.push(l), onLive: () => { live++; }, startDebugging: async () => { throw new Error('not in unit tests'); },
    } satisfies RunContext);
    if (!r.problem) model.applyResults(project.path, r.results, tests);
    const find = (name: string) => { const x = model.allTests().find(t => (t.title ?? t.method) === name); assert.ok(x, name); return x; };
    const state = (n: string) => model.state(find(n).id);
    return { model, r, live, output: output.join('\n'), state, first: (n: string) => state(n).results[0], cases: (n: string) => state(n).results.map(x => `${caseLabel(x.name, find(n))} ${x.outcome}`) };
  } finally {
    fs.rmSync(resultsDir, { recursive: true, force: true });
  }
}

test('runs the Go sample: go test and testify', { skip }, async () => {
  const { model, r, live, state, first, cases } = await run(path.join(fixtures, 'Calculator'), { env: { TESTELLIGENT_SAMPLE: 'on' } });
  assert.equal(r.problem, undefined);
  assert.deepEqual(model.allTests().filter(t => t.fromResults).map(t => t.id), [], 'every result matched a test found in source');
  assert.deepEqual(model.allTests().map(t => `${t.method} ${state(t.method).status}`), [
    'TestAdds passed', 'TestFails failed', 'TestSkipped skipped', 'TestAddsMany failed', 'TestReadsEnvironment passed', 'ExampleAdd passed', 'FuzzAdd passed',
    'TestAddsOne passed', 'TestFailsInSuite failed', 'TestSubtests passed', 'TestUpper passed', 'TestPanics failed']);
  assert.ok(live >= 12);
  const fails = first('TestFails');
  assert.equal(fails.message, 'got 2, want 3');
  assert.equal(fails.stackTrace, `at ${path.join(fixtures, 'Calculator/calc_test.go')}:17`);
  assert.equal(fails.stdout, 'printed by TestFails');
  assert.equal(first('TestSkipped').message, 'Not ready');
  assert.deepEqual(cases('TestAddsMany'), ['one_and_two passed', 'two_and_two failed']);
  assert.match(state('TestAddsMany').results[1].message!, /Add\(2, 2\) = 4, want 5/);
  assert.deepEqual(cases('FuzzAdd'), ['seed#0 passed']);
  assert.deepEqual(cases('TestSubtests'), ['small passed', 'large passed']);
  assert.match(first('TestFailsInSuite').message!, /Error:\s+Not equal:[\s\S]*sums differ/);
  assert.match(first('TestFailsInSuite').stackTrace!, /suite_test\.go:21/);
  const panic = first('TestPanics');
  assert.match(panic.message!, /^panic: assignment to entry in nil map/);
  assert.equal(panic.stackTrace, `at ${path.join(fixtures, 'Calculator/strs/strs_test.go')}:16`);
  assert.deepEqual(stackLocations(fails.stackTrace!).map(l => [path.basename(l.file), l.line]), [['calc_test.go', 17]]);
  assert.deepEqual(stackLocations(panic.stackTrace!).map(l => [path.basename(l.file), l.line]), [['strs_test.go', 16]]);
  assert.deepEqual(linkify('\t/p/a_test.go:12 +0x34').filter(x => 'file' in x), [{ text: '/p/a_test.go:12', file: '/p/a_test.go', line: 12 }]);
  assert.deepEqual(linkify('/p/x.go:5:2: error: undefined: y').filter(x => 'file' in x), [{ text: '/p/x.go:5:2', file: '/p/x.go', line: 5 }]);
});

test('runs chosen Go tests only', { skip }, async () => {
  const { model, r, output } = await run(path.join(fixtures, 'Calculator'), { only: t => ['TestAdds', 'TestAddsOne', 'TestUpper'].includes(t.method) });
  assert.equal(r.problem, undefined);
  assert.deepEqual(r.results.map(x => `${x.method} ${x.outcome}`).sort(), ['TestAdds passed', 'TestAddsOne passed', 'TestUpper passed']);
  assert.match(output, /-run \^TestMathSuite\$\/\^TestAddsOne\$/);
  assert.equal(model.allTests().filter(t => t.fromResults).length, 0);
});

test('runs godog scenarios, all and chosen', { skip }, async () => {
  const all = await run(path.join(fixtures, 'Shop'));
  assert.equal(all.r.problem, undefined);
  assert.deepEqual(all.model.allTests().map(t => `${t.title ?? t.method} ${all.model.state(t.id).status}`), [
    'TestPlain passed', 'Add two numbers passed', 'Wrong sum failed', 'Add <a> and <b> failed', 'Reads the environment failed', 'Add two numbers passed']);
  assert.deepEqual(all.cases('Add <a> and <b>'), ['a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed']);
  const wrong = all.first('Wrong sum');
  assert.equal(wrong.message, 'expected 3, got 2');
  assert.equal(wrong.stackTrace, `at ${path.join(fixtures, 'Shop/features/calculator.feature')}:8`);
  assert.equal(all.state('Add <a> and <b>').results[1].stackTrace, `at ${path.join(fixtures, 'Shop/features/calculator.feature')}:19`);
  assert.deepEqual(all.r.messages, []);

  const chosen = await run(path.join(fixtures, 'Shop'), { env: { TESTELLIGENT_SAMPLE: 'on' }, only: t => t.namespace === 'features/sub' || t.title === 'Reads the environment' });
  assert.deepEqual(chosen.r.results.map(x => `${x.className} ${x.displayName} ${x.outcome}`), ['features.Calculator Reads the environment passed', 'features/sub.Nested Add two numbers passed']);
  assert.match(chosen.output, /-run \^TestFeatures\$\/\^\(Reads_the_environment\|Add_two_numbers#01\)\$/);
});
