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
import { compileErrors, findSwiftProjects, parseId, swiftAdapter, swiftFilters } from '../../src/swift/adapter';

test('finds the package and parses Swift Testing ids', () => {
  const [p] = findSwiftProjects(fixtures).projects;
  assert.deepEqual([p.name, p.targets.map(t => path.relative(fixtures, t.dir))], ['Calculator', ['Calculator/Tests/CalculatorTests']]);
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
  const [project] = findSwiftProjects(o.dir ?? fixtures).projects;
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
