import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scanSwift, settleXCTest, tokenize } from '../../src/swift/scan';

const fixtures = path.resolve(__dirname, '../../../test/fixtures/Swift');
const all = (source: string) => { const s = scanSwift(source); return [...s.tests, ...settleXCTest([s])[0]]; };
const names = (source: string) => all(source).map(t => [...t.types, t.name].join('.') + (t.parameterized ? ' *' : ''));

test('finds the Swift Testing sample tests', () => {
  const s = scanSwift(fs.readFileSync(path.join(fixtures, 'Calculator/Tests/CalculatorTests/SwiftTestingTests.swift'), 'utf8'));
  assert.deepEqual(s.tests.map(t => [[...t.types, t.name].join('.'), t.title, t.tags.join(), t.parameterized]), [
    ['CalculatorSuite.adds()', undefined, '', false], ['CalculatorSuite.fails()', undefined, 'slow', false], ['CalculatorSuite.skipped()', undefined, '', false],
    ['CalculatorSuite.addsMany(a:b:sum:)', 'Adds many', '', true], ['CalculatorSuite.readsEnvironment()', undefined, '', false],
    ['CalculatorSuite.Nested.works()', undefined, '', false], ['freeStanding()', undefined, '', false]]);
  assert.deepEqual(s.types.map(t => [t.types.join('.'), t.title, t.line]), [['CalculatorSuite', 'Calculator suite', 9], ['CalculatorSuite.Nested', undefined, 32]]);
  assert.equal(s.tests[0].line, 12);
});

test('finds the XCTest sample tests', () => {
  assert.deepEqual(names(fs.readFileSync(path.join(fixtures, 'Calculator/Tests/CalculatorTests/XCTestTests.swift'), 'utf8')),
    ['CalculatorXCTests.testAdds', 'CalculatorXCTests.testFails', 'CalculatorXCTests.testSkipped', 'CalculatorXCTests.testReadsEnvironment']);
});

test('reads tricky Swift', () => {
  assert.deepEqual(names(`
/* outer /* nested */ @Test func no() {} */
let s = "\\(f("}")) @Test func no() {}"
let r = #"@Test func "no"() {}"#
let m = """
  @Test func no() {}
  """
@MainActor final class UI: XCTestCase {
  override func setUp() { super.setUp() }
  func testOne() async throws { let x = { func testNo() {} } }
  private func testHidden() {}
  func testWithArgument(_ x: Int) {}
  static func testStatic() {}
  func helper() {}
}
extension UI { func testInExtension() {} }
class Base: XCTestCase {}
class Derived: Base { func testInherited() {} }
class Plain { func testNotATest() {} }
@Suite(.serialized, .tags(.ui)) struct S {
  @Test("Named", .tags(.fast), arguments: [1, 2], ["a"]) func two(_ n: Int, label s: String) async throws {}
  @available(macOS 99, *) @Test func generic<T: Equatable>(x: inout T, y: @escaping () -> Void = {}) {}
  @Test static func no() {}
}
extension S { @Test func fromExtension() {} }
enum Namespace { @Suite struct Inner { @Test func deep() {} } }
`), ['UI.testOne', 'S.two(_:label:) *', 'S.generic(x:y:)', 'S.fromExtension()', 'Namespace.Inner.deep()', 'UI.testInExtension', 'Derived.testInherited']);
  const tagged = all('@Suite(.tags(.ui)) struct S { @Test(.tags(.fast)) func a() {} }');
  assert.deepEqual(tagged[0].tags, ['ui', 'fast']);
});

test('follows XCTestCase subclasses across files', () => {
  const base = scanSwift('class BaseCase: XCTestCase {}');
  const derived = scanSwift('final class Real: BaseCase { func testIt() {} }');
  assert.deepEqual(settleXCTest([base, derived]).map(l => l.map(t => t.name)), [[], ['testIt']]);
});

test('tokenizer keeps line numbers across strings and comments', () => {
  assert.deepEqual(tokenize('a /* x\n/* y */\n*/ "s\\(t("\\n"))"\n"""\nm\n""" b').map(t => [t.value, t.line]), [['a', 0], ['s\\(t("\\n"))', 2], ['m', 3], ['b', 5]]);
});

import * as os from 'node:os';
import type { RunContext } from '../../src/languages/adapter';
import { stackLocations } from '../../src/links';
import { caseLabel, TestModel, type TestInfo } from '../../src/model';
import { exampleResultName } from '../../src/bdd/gherkin';
import { compileErrors, findSwiftProjects, parseId, swiftAdapter, swiftFilters } from '../../src/swift/adapter';

test('finds the package and parses Swift Testing ids', () => {
  const projects = findSwiftProjects(fixtures).projects.map(p => [p.name, p.targets.map(t => `${path.relative(fixtures, t.dir)} ${t.cucumber ?? '-'}`)]);
  assert.deepEqual(projects.sort(), [['Basket', ['Basket/Tests/BasketTests testing']], ['Calculator', ['Calculator/Tests/CalculatorTests -']], ['Shop', ['Shop/Tests/ShopTests xctest']]]);
  assert.deepEqual(parseId('M.S/N/works()/F.swift:33:10'), { target: 'M', types: ['S', 'N'], method: 'works()' });
  assert.deepEqual(parseId('M.free(a:)/F.swift:1:2'), { target: 'M', types: [], method: 'free(a:)' });
});

test('builds filters for both frameworks', () => {
  const t = (classPath: string[], method: string) => ({ namespace: 'T', classPath, className: ['T', ...classPath].join('.'), method }) as TestInfo;
  assert.deepEqual(swiftFilters([t(['C'], 'testA'), t(['S', 'N'], 'a(x:)'), t([], 'free()'), t(['W'], 'b()')], new Set(['T.W'])), ['^T\\.C/testA$', '^T\\.S/N/a\\(x:\\)', '^T\\.free\\(\\)', '^T\\.W/']);
});

test('reads both forms of compiler errors', () => {
  assert.deepEqual(compileErrors([
    '/p/A.swift:8:46: error: missing argument', '   |   `- error: missing argument', 'error: /p/B.swift:3:30 expected initial value', 'error: Build failed',
    '/p/C.swift:12: error: -[T.C testFails] : XCTAssertEqual failed', '/p/A.swift:8:46: error: missing argument',
  ]), ['/p/A.swift:8:46: error: missing argument', '/p/B.swift:3:30: error: expected initial value']);
});

const skip = !!process.env.TESTELLIGENT_SKIP_SWIFT && 'TESTELLIGENT_SKIP_SWIFT is set';

async function run(o: { env?: Record<string, string>; only?: (t: TestInfo) => boolean; dir?: string } = {}) {
  const [project] = findSwiftProjects(o.dir ?? path.join(fixtures, 'Calculator')).projects;
  const scan = swiftAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
  const model = new TestModel();
  model.setProject(project, scan.tests, scan.classes);
  const tests = model.allTests().filter(o.only ?? (() => true));
  const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-swift-')));
  const output: string[] = [];
  let live = 0;
  try {
    const r = await swiftAdapter.run(project, {
      tests, selectors: model.selectors(project.path, tests), resultsDir, debug: false, env: o.env ?? {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
      settings: <T>(_: string, fallback: T) => fallback, onOutput: l => output.push(l), onLive: () => { live++; }, startDebugging: async () => { throw new Error('not in unit tests'); },
    } satisfies RunContext);
    if (!r.problem) model.applyResults(project.path, r.results, tests);
    const find = (name: string) => { const x = model.allTests().find(t => t.method === name); assert.ok(x, name); return x; };
    return { model, r, live, project, output: output.join('\n'), first: (n: string) => model.state(find(n).id).results[0], cases: (n: string) => model.state(find(n).id).results.map(x => `${caseLabel(x.name, find(n))} ${x.outcome}`) };
  } finally {
    fs.rmSync(resultsDir, { recursive: true, force: true });
  }
}

test('runs the Swift sample: XCTest and Swift Testing together', { skip }, async () => {
  const { model, r, live, project, first, cases, output } = await run({ env: { TESTELLIGENT_SAMPLE: 'on' } });
  assert.deepEqual(model.allTests().filter(t => t.fromResults).map(t => t.id), [], 'every result matched a test found in source');
  assert.equal(project.framework, 'Swift Testing, XCTest');
  assert.deepEqual(Object.fromEntries(model.allTests().map(t => [[...t.classPath, t.method].join('.'), model.state(t.id).status])), {
    'CalculatorSuite.adds()': 'passed', 'CalculatorSuite.fails()': 'failed', 'CalculatorSuite.skipped()': 'skipped', 'CalculatorSuite.addsMany(a:b:sum:)': 'failed',
    'CalculatorSuite.readsEnvironment()': 'passed', 'CalculatorSuite.Nested.works()': 'passed', 'freeStanding()': 'passed',
    'CalculatorXCTests.testAdds': 'passed', 'CalculatorXCTests.testFails': 'failed', 'CalculatorXCTests.testSkipped': 'skipped', 'CalculatorXCTests.testReadsEnvironment': 'passed' }, output);
  assert.equal(live, r.results.length);
  assert.deepEqual(cases('addsMany(a:b:sum:)').sort(), ['(1, 2, 3) passed', '(2, 2, 5) failed']);
  assert.match(first('fails()').message!, /^Expectation failed: calculator\.add\(2, 2\) == 5/);
  assert.deepEqual(stackLocations(first('fails()').stackTrace!).map(l => [path.basename(l.file), l.line]), [['SwiftTestingTests.swift', 19]]);
  assert.equal(first('skipped()').message, 'Not ready');
  assert.match(first('testFails').message!, /XCTAssertEqual failed: \("4"\) is not equal to \("5"\)/);
  assert.deepEqual(stackLocations(first('testFails').stackTrace!).map(l => [path.basename(l.file), l.line]), [['XCTestTests.swift', 12]]);
  assert.equal(first('testSkipped').message, 'Not ready');
});

test('runs only the chosen tests', { skip }, async () => {
  const wanted = new Set(['addsMany(a:b:sum:)', 'works()', 'testAdds', 'freeStanding()']);
  const { r } = await run({ only: t => wanted.has(t.method) });
  assert.deepEqual([...new Set(r.results.map(x => x.method))].sort(), [...wanted].sort());
  assert.equal(r.results.length, 5);
});

test('a test target that does not compile says so', { skip }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-swift-')));
  try {
    fs.cpSync(path.join(fixtures, 'Calculator'), path.join(dir, 'Calculator'), { recursive: true, filter: f => !/[\\/]\.build$/.test(f) });
    const file = path.join(dir, 'Calculator/Tests/CalculatorTests/XCTestTests.swift');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('XCTAssertEqual(Calculator().add(2, 2), 4)', 'XCTAssertEqual(Calculator().add(2, 2), )'));
    const { r } = await run({ dir });
    assert.match(r.problem!, /^The build failed before any test ran\.\n.*XCTestTests\.swift:\d+:\d+: error: /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { cucumberResults, featureId, featureIdOfUri, scenarioList, scenarioStart } from '../../src/swift/cucumber';
import { runPlan, type SwiftProject } from '../../src/swift/adapter';

test('names features and scenarios as CucumberSwift does', () => {
  assert.equal(featureId('/p/Tests/T', '/p/Tests/T/Features/Sub/A.feature'), 'Features/Sub/A.feature');
  assert.equal(featureId('/p/Tests/T', '/p/Tests/T/Loose.feature'), 'Features/Loose.feature');
  assert.equal(featureIdOfUri('file:///b/T.xctest/Contents/Resources/T_T.bundle/Contents/Resources/Features/A%20B.feature'), 'Features/A B.feature');
  assert.equal(featureIdOfUri('file:///b/T.xctest/Features/A.feature'), 'Features/A.feature');
  const lines = ['Feature: F', '', '  @slow', '  # why', '  @tag2', '  Scenario: S', '  Scenario: T'];
  assert.equal(scenarioStart(lines, 5), 3);
  assert.equal(scenarioStart(lines, 6), 7);
});

function cucumberProject(name: string) {
  const [project] = findSwiftProjects(path.join(fixtures, name)).projects;
  const scan = swiftAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
  const model = new TestModel();
  model.setProject(project, scan.tests, scan.classes);
  return { project, model, scan };
}

test('lists CucumberSwift scenarios with the ids it runs them by', () => {
  for (const name of ['Shop', 'Basket']) {
    const { project, model } = cucumberProject(name);
    const scenarios = model.allTests().filter(t => t.bdd);
    assert.deepEqual(scenarios.map(t => `${t.className}/${t.method} ${t.runId}`).filter(x => x.includes('Calculator')), [
      `${name}Tests/Features.Calculator/Add two numbers Features/Calculator.feature:3`, `${name}Tests/Features.Calculator/Wrong sum Features/Calculator.feature:9`,
      `${name}Tests/Features.Calculator/Add <a> and <b> Features/Calculator.feature:15`, `${name}Tests/Features.Calculator/Reads the environment Features/Calculator.feature:26`,
      `${name}Tests/Features.Calculator/Not ready yet Features/Calculator.feature:29`]);
    assert.equal(scenarioList(scenarios.filter(t => /Wrong|<a>/.test(t.method))), 'Features/Calculator.feature:9,Features/Calculator.feature:23,Features/Calculator.feature:24');
    assert.match(project.framework ?? "", /CucumberSwift/);
  }
});

test('plans runs around what each CucumberSwift runner can choose', () => {
  const plan = (name: string, pick: (t: TestInfo) => boolean) => {
    const { project, model } = cucumberProject(name);
    const tests = model.allTests().filter(pick);
    const p = runPlan(project as SwiftProject, { tests, selectors: model.selectors(project.path, tests), resultsDir: '/r' });
    return [p.filters, p.extra, p.env, p.unfiltered];
  };
  const wrong = (t: TestInfo) => t.method === 'Wrong sum';
  assert.deepEqual(plan('Basket', t => wrong(t) || t.method === 'plain()'), [['^BasketTests\\.plain\\(\\)', '^BasketTests\\.CucumberFeatures/'], [], { CUCUMBER_REPORT_PATH: '/r/cucumber.json', CUCUMBER_SCENARIOS: 'Features/Calculator.feature:9' }, false]);
  assert.deepEqual(plan('Basket', t => t.method === 'plain()'), [['^BasketTests\\.plain\\(\\)'], [], { CUCUMBER_REPORT_PATH: '/r/cucumber.json', CUCUMBER_SCENARIOS: '' }, false]);
  assert.deepEqual(plan('Shop', wrong), [[], ['--disable-swift-testing'], { CUCUMBER_REPORT_PATH: '/r/cucumber.json', CUCUMBER_SCENARIOS: 'Features/Calculator.feature:9' }, true]);
  assert.deepEqual(plan('Shop', t => t.method === 'testPlain'), [['^ShopTests\\.PlainTests/'], [], { CUCUMBER_REPORT_PATH: '/r/cucumber.json', CUCUMBER_SCENARIOS: '' }, false]);
});

test('reads CucumberSwift reports', () => {
  const { model } = cucumberProject('Shop');
  const step = (line: number, status: string, error_message?: string) => ({ keyword: 'Then ', name: `step ${line}`, line, result: { status, duration: 2e6, ...(error_message ? { error_message } : {}) } });
  const results = cucumberResults([{ uri: 'file:///x/ShopTests.xctest/Contents/Resources/Shop_ShopTests.bundle/Contents/Resources/Features/Calculator.feature', elements: [
    { type: 'scenario', line: 9, steps: [step(11, 'passed'), step(13, 'failed', 'Expectation failed: result == expected (error)')] },
    { type: 'scenario', line: 24, steps: [step(16, 'passed'), step(19, 'undefined')] },
    { type: 'scenario', line: 29, steps: [step(30, 'skipped')] },
    { type: 'scenario', line: 99, steps: [] },
  ] }], model.allTests());
  assert.deepEqual(results.map(r => [r.method, r.displayName, r.outcome, r.durationMs, r.message, r.stackTrace && path.relative(fixtures, r.stackTrace.slice(3))]), [
    ['Wrong sum', 'Wrong sum', 'failed', 4, 'Expectation failed: result == expected\nStep: Then step 13', 'Shop/Tests/ShopTests/Features/Calculator.feature:13'],
    ['Add <a> and <b>', exampleResultName('Add <a> and <b>', model.allTests().find(t => t.method === 'Add <a> and <b>')!.bdd!.examples[1]), 'failed', 4, 'No step definition matches: Then step 19', 'Shop/Tests/ShopTests/Features/Calculator.feature:19'],
    ['Not ready yet', 'Not ready yet', 'skipped', 2, undefined, undefined],
  ]);
});

const cucumberSkip = skip || (!!process.env.TESTELLIGENT_SKIP_CUCUMBER_SWIFT && 'TESTELLIGENT_SKIP_CUCUMBER_SWIFT is set');

for (const name of ['Shop', 'Basket']) {
  test(`runs ${name}: CucumberSwift scenarios, all and chosen`, { skip: cucumberSkip }, async () => {
    const all = await run({ dir: path.join(fixtures, name), env: { TESTELLIGENT_SAMPLE: 'on' } });
    assert.equal(all.r.problem, undefined, all.output);
    const status = Object.fromEntries(all.model.allTests().map(t => [t.method, all.model.state(t.id).status]));
    assert.deepEqual(status, {
      [name === 'Shop' ? 'testPlain' : 'plain()']: 'passed', 'Add two numbers': 'passed', 'Wrong sum': 'failed', 'Add <a> and <b>': 'failed', 'Reads the environment': 'passed',
      'Not ready yet': 'skipped', 'Deep one': 'passed', ...(name === 'Basket' ? { Outside: 'passed' } : {}),
    }, all.output);
    assert.deepEqual(all.cases('Add <a> and <b>').sort(), ['a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed']);
    assert.deepEqual(stackLocations(all.first('Wrong sum').stackTrace!).map(l => [path.relative(fixtures, l.file), l.line]), [[`${name}/Tests/${name}Tests/Features/Calculator.feature`, 13]]);
    const chosen = await run({ dir: path.join(fixtures, name), only: t => t.method === 'Wrong sum' || t.method === 'Deep one' });
    assert.deepEqual(chosen.r.results.map(x => x.method).sort(), ['Deep one', 'Wrong sum'], chosen.output);
  });
}
