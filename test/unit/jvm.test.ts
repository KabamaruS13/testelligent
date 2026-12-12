import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RunContext } from '../../src/languages/adapter';
import { stackLocations } from '../../src/links';
import { caseLabel, TestModel, type TestInfo } from '../../src/model';
import { jvmAdapter, ownFrames, sourceOf } from '../../src/jvm/adapter';
import { findJvmProjects } from '../../src/jvm/projects';
import { scanJvm } from '../../src/jvm/scan';

const fixtures = path.resolve(__dirname, '../../../test/fixtures/Java');
const names = (source: string, kotlin = false) => scanJvm(source, kotlin).tests.map(t => [...t.classPath, t.name].join('.') + (t.parameterized ? ' *' : ''));

test('finds JUnit 5 and JUnit 4 tests in Java', () => {
  const s = scanJvm(fs.readFileSync(path.join(fixtures, 'maven-app/junit/src/test/java/samples/CalculatorTest.java'), 'utf8'), false);
  assert.equal(s.package, 'samples');
  assert.deepEqual(s.tests.map(t => [t.classPath.join('.'), t.name, t.title, t.tags.join(), t.parameterized]), [
    ['CalculatorTest', 'adds', undefined, '', false], ['CalculatorTest', 'fails', undefined, 'slow', false], ['CalculatorTest', 'skipped', undefined, '', false],
    ['CalculatorTest', 'addsMany', undefined, '', true], ['CalculatorTest', 'repeats', undefined, '', true], ['CalculatorTest', 'named', 'Has a nice name', '', false],
    ['CalculatorTest', 'readsEnvironment', undefined, '', false], ['CalculatorTest.WhenNested', 'works', undefined, '', false]]);
  assert.equal(s.tests[0].line, 16);
});

test('reads tricky Java', () => {
  assert.deepEqual(names(`
@SuppressWarnings({"a", "b"}) @Tag("db")
public final class A<T extends Comparable<T>> extends Base<T> implements B, C {
  private static final Map<String, Integer> m = new HashMap<>() {{ put("x", 1); }};
  String block = """
      @Test void inATextBlock() {}
      """;
  char brace = '{';
  /* @Test void comment() {} */
  static { init(); }
  A() { super(); }
  @org.junit.jupiter.api.Test public <X> void generic() throws Exception { if (a < b) { run(() -> { }); } }
  @Test(expected = IllegalStateException.class, timeout = 10) public void old() {}
  @BeforeEach void setUp() {}
  void helper() { class Local { @Test void no() {} } }
  enum Kind { ONE, TWO { @Test void no() {} } }
  record Point(int x, int y) {}
  @TestFactory Stream<DynamicTest> dynamic() { return null; }
  static class Deep { @Nested class Er { @Test void most() {} } }
}
abstract class Shared { @Test void inherited() {} }
interface Contract { @Test default void kept() {} }
class Three extends junit.framework.TestCase { public void testOld() {} public void other() {} }
`), ['A.generic', 'A.old', 'A.dynamic *', 'A.Deep.Er.most', 'Three.testOld']);
});

test('finds TestNG tests, groups and classes marked as a whole', () => {
  const s = scanJvm(fs.readFileSync(path.join(fixtures, 'maven-app/testng/src/test/java/samples/ShopTest.java'), 'utf8'), false);
  assert.deepEqual(s.tests.map(t => [t.name, t.tags.join(), t.parameterized]), [['adds', 'fast', false], ['fails', 'slow,money', false], ['skipped', '', false], ['addsMany', '', true], ['readsEnvironment', '', false]]);
  assert.deepEqual(names('import org.testng.annotations.*;\n@Test(groups = "all") public class W { public void one() {} void two() {} @BeforeClass public void up() {} public int three() { return 1; } }'), ['W.one']);
});

test('finds Kotlin tests, with names in backticks and expression bodies', () => {
  assert.deepEqual(names(fs.readFileSync(path.join(fixtures, 'gradle-app/kotlin/src/test/kotlin/samples/CalculatorTest.kt'), 'utf8'), true),
    ['CalculatorTest.adds', 'CalculatorTest.fails with a readable name', 'CalculatorTest.skipped', 'CalculatorTest.addsMany *', 'CalculatorTest.readsEnvironment', 'CalculatorTest.WhenNested.works']);
  assert.deepEqual(names(`
@file:JvmName("X")
package a.b
import x.Test
data class Plain(val a: Int = 1)
object Helper
internal class T(private val x: Int = f("}")) : Base(), Other by x {
  /* outer /* nested */ @Test fun no() {} */
  val s = "\${if (a) "{" else "}"} @Test fun no() {}"
  val lazy by lazy { 1 }
  val kind = T::class
  @get:Rule val rule = Rule()
  @Test fun one(): Unit = runBlocking { val x = object : Y { fun z() {} } }
  @Test suspend fun <A> two() where A : B { }
  fun helper() = 3
  companion object { @JvmStatic fun rows() = listOf(1) }
  @Test fun three() = assertTrue(true)
}
class U { @Test fun four() {} }`, true), ['T.one', 'T.two', 'T.three', 'U.four']);
});

test('finds tests in every Kotest style', () => {
  assert.deepEqual(names(fs.readFileSync(path.join(fixtures, 'gradle-app/kotlin/src/test/kotlin/samples/KotestSpecs.kt'), 'utf8'), true), [
    'FunSpecTest.adds', 'FunSpecTest.fails', 'FunSpecTest.skipped', 'FunSpecTest.inside a context.works', 'FunSpecTest.inside a context.loop $n *',
    'StringSpecTest.length should return size of string', 'StringSpecTest.off', 'DescribeSpecTest.a shop.sells', 'DescribeSpecTest.a shop.when closed.does not sell',
    'ShouldSpecTest.be short', 'ShouldSpecTest.nested.be shorter', 'BehaviorSpecTest.a calculator.two numbers are added.the sum comes out',
    'FreeSpecTest.outer.inner', 'WordSpecTest.a word should.have letters']);
  assert.deepEqual(names(`
class A : FunSpec() {
  init {
    test("in init") { listOf("not a test").forEach { } }
    fun shared() { test("in a helper") { } }
    xcontext("off").config(tags = setOf(X)) { test("inside").config(enabled = false) { } }
  }
}
class B(val x: Int) : FeatureSpec({ feature("f") { scenario("s") { call("argument") { } } } })
abstract class C : FunSpec({ test("abstract") { } })`, true), ['A.in init', 'A.off.inside', 'B.f.s']);
});

test('recognises classes that run Cucumber', () => {
  const kinds = (source: string) => scanJvm(source, false).classes.map(c => c.cucumber);
  assert.deepEqual(kinds('@Suite @IncludeEngines("cucumber") class A {} @RunWith(Cucumber.class) public class B {} public class C extends AbstractTestNGCucumberTests {} class D {}'), ['suite', 'runner', 'runner', undefined]);
});

test('finds Gradle and Maven modules, with their frameworks and how to run them', () => {
  const { projects } = findJvmProjects(fixtures);
  assert.deepEqual(projects.map(p => [path.relative(fixtures, p.path), p.framework, path.basename(p.buildRoot), p.tool === 'gradle' ? `${p.module}:${p.task}` : p.task, p.siblings]), [
    ['gradle-app/cucumber#test', 'Cucumber', 'gradle-app', ':cucumber:test', 5], ['gradle-app/junit#test', 'JUnit', 'gradle-app', ':junit:test', 5],
    ['gradle-app/junit4#test', 'JUnit', 'gradle-app', ':junit4:test', 5],
    ['gradle-app/kotlin#test', 'JUnit, Kotest', 'gradle-app', ':kotlin:test', 5], ['gradle-app/testng#test', 'TestNG', 'gradle-app', ':testng:test', 5],
    ['maven-app/cucumber#test', 'Cucumber', 'maven-app', 'test', 3], ['maven-app/junit#test', 'JUnit', 'maven-app', 'test', 3], ['maven-app/testng#test', 'TestNG', 'maven-app', 'test', 3]]);
});

test('understands other Gradle layouts', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-jvm-')));
  try {
    const t = 'import org.junit.jupiter.api.Test; class T { @Test void x() {} }';
    for (const [f, text] of Object.entries({
      'settings.gradle': "include ':core', ':app'\nproject(':core').projectDir = file('modules/the-core')", 'build.gradle': '',
      'modules/the-core/src/test/java/T.java': t, 'modules/the-core/src/integrationTest/java/I.java': t, 'modules/the-core/src/main/java/M.java': 'class M {}',
      'app/build.gradle.kts': 'plugins { id("com.android.application") }', 'app/src/test/java/T.java': t, 'app/src/androidTest/java/T.java': t, 'app/build/src/test/java/T.java': t,
    })) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    assert.deepEqual(findJvmProjects(dir).projects.map(p => [p.name, `${p.module}:${p.task}`]), [['app', ':app:testDebugUnitTest'], ['the-core (integrationTest)', ':core:integrationTest'], ['the-core', ':core:test']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stack traces keep the build\'s own frames, with full paths', () => {
  const sources = new Map([['A.java', ['/w/src/test/java/p/A.java', '/w/src/test/java/q/A.java']], ['K.kt', ['/w/src/K.kt']]]);
  assert.equal(ownFrames('E: boom\n\tat org.junit.X.y(X.java:1)\n\tat app//q.A.m(A.java:5)\n\tat p.K$f$1.invoke(K.kt:7)\nCaused by: F\n\tat p.A$B.<init>(A.java:9)\n\t... 3 more', sources),
    '\tat q.A.m(/w/src/test/java/q/A.java:5)\n\tat p.K$f$1.invoke(/w/src/K.kt:7)\nCaused by: F\n\tat p.A$B.<init>(/w/src/test/java/p/A.java:9)');
  const twins = new Map([['A.java', ['/w/one/src/p/A.java', '/w/two/src/p/A.java', '/v/src/p/A.java']]]);
  assert.equal(ownFrames('E\n\tat p.A.m(A.java:5)', twins, ['/w/two', '/w']), '\tat p.A.m(/w/two/src/p/A.java:5)');
  assert.equal(ownFrames('E\n\tat org.X.y(X.java:1)', sources), '\tat org.X.y(X.java:1)');
  assert.deepEqual(stackLocations('\tat q.A.m(/w/my src/A.java:5)\n[ERROR] /w/B.java:[12,5] oops\ne: file:///w/K.kt:3:1 oops').map(l => `${l.file}:${l.line}`), ['/w/my src/A.java:5', '/w/B.java:12', '/w/K.kt:3']);
});

test('finds the source behind a copy in a build folder', () => {
  const p = { dir: '/w/one', buildRoot: '/w', sources: new Map([['A.kt', ['/w/one/src/test/kotlin/p/A.kt', '/w/one/src/test/kotlin/q/A.kt', '/w/two/src/test/kotlin/p/A.kt']]]) };
  assert.equal(sourceOf('/w/one/bin/test/q/A.kt', p), '/w/one/src/test/kotlin/q/A.kt');
  assert.equal(sourceOf('/w/two/bin/test/p/A.kt', p), '/w/two/src/test/kotlin/p/A.kt');
  assert.equal(sourceOf('/w/one/src/test/kotlin/p/A.kt', p), '/w/one/src/test/kotlin/p/A.kt');
  assert.equal(sourceOf('/elsewhere/A.kt', p), '/elsewhere/A.kt');
  assert.equal(sourceOf('/w/one/B.kt', p), '/w/one/B.kt');
});

const skip = !!process.env.TESTELLIGENT_SKIP_JAVA && 'TESTELLIGENT_SKIP_JAVA is set';

/** Scans modules of one build into a model, runs them together and stores the results. */
async function run(build: 'gradle-app' | 'maven-app', o: { env?: Record<string, string>; only?: (t: TestInfo) => boolean; root?: string } = {}) {
  const root = path.join(o.root ?? fixtures, build);
  const model = new TestModel();
  const projects = findJvmProjects(root).projects;
  for (const p of projects) { const s = jvmAdapter.scan(p, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') }); assert.deepEqual(s.notes, []); model.setProject(p, s.tests, s.classes); }
  const chosen = model.allTests().filter(o.only ?? (() => true));
  const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-jvm-')));
  const output: string[] = [];
  let live = 0;
  const items = projects.map(project => ({ project, tests: chosen.filter(t => t.project === project.path) })).filter(i => i.tests.length);
  try {
    const outcomes = await jvmAdapter.runTogether!.run(items.map(i => ({ project: i.project, context: {
      tests: i.tests, selectors: model.selectors(i.project.path, i.tests), resultsDir, debug: false, env: o.env ?? {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
      settings: <T>(_: string, fallback: T) => fallback, onOutput: (l: string) => { output.push(l); }, onLive: () => { live++; }, startDebugging: async () => { throw new Error('not in unit tests'); },
    } satisfies RunContext })));
    outcomes.forEach((r, n) => { if (!r.problem) model.applyResults(items[n].project.path, r.results, items[n].tests); });
    const find = (module: string, name: string) => { const t = model.allTests().find(x => x.project.includes(`/${module}#`) && x.method === name); assert.ok(t, `${name} in ${module}`); return t; };
    const summary = (module: string) => Object.fromEntries(model.allTests().filter(t => t.project.includes(`/${module}#`)).map(t => [[...t.classPath, t.method].join(' > '), model.state(t.id).status]));
    const cases = (module: string, name: string) => model.state(find(module, name).id).results.map(x => `${caseLabel(x.name, find(module, name))} ${x.outcome}`);
    return { model, outcomes, live, summary, cases, first: (m: string, n: string) => model.state(find(m, n).id).results[0], output: output.join('\n') };
  } finally {
    fs.rmSync(resultsDir, { recursive: true, force: true });
  }
}
const strangers = (m: TestModel) => m.allTests().filter(t => t.fromResults).map(t => t.id);

const calculator = { 'CalculatorTest > adds': 'passed', 'CalculatorTest > fails': 'failed', 'CalculatorTest > skipped': 'skipped', 'CalculatorTest > addsMany': 'failed', 'CalculatorTest > repeats': 'passed',
  'CalculatorTest > named': 'passed', 'CalculatorTest > readsEnvironment': 'passed', 'CalculatorTest > WhenNested > works': 'passed' };
const scenarios = { 'Calculator > Add two numbers': 'passed', 'Calculator > Adding goes wrong': 'failed', 'Calculator > Not ready yet': 'skipped', 'Calculator > Add <a> and <b>': 'failed', 'Calculator > Reads the environment': 'passed' };

for (const build of ['gradle-app', 'maven-app'] as const) {
  test(`runs the whole ${build} in one go`, { skip }, async () => {
    const r = await run(build, { env: { TESTELLIGENT_SAMPLE: 'on' } });
    assert.deepEqual(strangers(r.model), [], 'every result matched a test found in source');
    assert.equal(r.output.split('\n').filter(l => l.startsWith('> ') && / -(I|B) /.test(l)).length, 1);
    assert.deepEqual(r.summary('junit'), build === 'maven-app' ? { ...calculator, 'OldStyleTest > addsTheOldWay': 'passed', 'OldStyleTest > skippedTheOldWay': 'skipped' } : calculator, r.output);
    const { 'ShopTest > skipped': disabled, ...shop } = r.summary('testng');
    assert.deepEqual(shop, { 'ShopTest > adds': 'passed', 'ShopTest > fails': 'failed', 'ShopTest > addsMany': 'failed', 'ShopTest > readsEnvironment': 'passed' });
    assert.equal(disabled, 'skipped');
    assert.deepEqual(r.summary('cucumber'), scenarios);
    assert.equal(r.first('junit', 'adds').stdout, 'adding 2 and 2');
    assert.equal(r.first('testng', 'adds').stdout, 'adding 2 and 2');
    assert.deepEqual(r.cases('junit', 'addsMany').map(c => c.slice(0, 3) + c.slice(-7)), ['[1] passed', '[2] failed']);
    assert.deepEqual(r.cases('cucumber', 'Add <a> and <b>'), ['a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed', 'a: -1, b: -2, sum: -3 passed']);
    assert.equal(r.first('junit', 'fails').message, 'expected: <5> but was: <4>');
    assert.match(r.first('junit', 'fails').stackTrace!, /^\tat samples\.CalculatorTest\.fails\(.*\/junit\/src\/test\/java\/samples\/CalculatorTest\.java:25\)$/);
    assert.match(r.first('cucumber', 'Adding goes wrong').message!, /^Then the result should be 5\nexpected: <5> but was: <4>/);
    assert.match(r.first('cucumber', 'Adding goes wrong').stdout!, /When the two numbers are added \.\.\. passed\n.*\n\nadded 2 and 2$/);
    if (build === 'gradle-app') {
      assert.deepEqual(r.summary('junit4'), { 'OldStyleTest > adds': 'passed', 'OldStyleTest > fails': 'failed', 'OldStyleTest > skipped': 'skipped', 'OldStyleTest > Rows > addsMany': 'failed' });
      assert.deepEqual(r.cases('junit4', 'addsMany'), ['[0] passed', '[1] failed']);
      assert.equal(r.first('junit4', 'fails').message, 'expected:<5> but was:<4>');
      assert.match(r.first('junit4', 'fails').stackTrace!, /OldStyleTest\.java:21\)$/);
      assert.deepEqual(r.summary('kotlin'), {
        'CalculatorTest > adds': 'passed', 'CalculatorTest > fails with a readable name': 'failed', 'CalculatorTest > skipped': 'skipped', 'CalculatorTest > addsMany': 'failed', 'CalculatorTest > readsEnvironment': 'passed', 'CalculatorTest > WhenNested > works': 'passed',
        'FunSpecTest > adds': 'passed', 'FunSpecTest > fails': 'failed', 'FunSpecTest > skipped': 'skipped', 'FunSpecTest > inside a context > works': 'passed', 'FunSpecTest > inside a context > loop $n': 'passed',
        'StringSpecTest > length should return size of string': 'passed', 'StringSpecTest > off': 'skipped', 'DescribeSpecTest > a shop > sells': 'passed', 'DescribeSpecTest > a shop > when closed > does not sell': 'failed',
        'ShouldSpecTest > be short': 'passed', 'ShouldSpecTest > nested > be shorter': 'passed', 'BehaviorSpecTest > a calculator > two numbers are added > the sum comes out': 'passed', 'FreeSpecTest > outer > inner': 'passed', 'WordSpecTest > a word should > have letters': 'passed' });
      assert.deepEqual(r.cases('kotlin', 'loop $n'), ['loop 1 passed', 'loop 2 passed']);
    }
  });

  test(`runs only the chosen tests of ${build}`, { skip }, async () => {
    const wanted = new Set(['addsMany', 'works', 'fails with a readable name', 'Add <a> and <b>', 'addsTheOldWay', ...(build === 'gradle-app' ? ['loop $n'] : [])]);
    const r = await run(build, { only: t => wanted.has(t.method) });
    const ran = r.model.allTests().filter(t => !['none'].includes(r.model.state(t.id).status));
    assert.deepEqual(ran.filter(t => !wanted.has(t.method)).map(t => t.method), [], 'nothing else ran');
    assert.deepEqual(ran.filter(t => ['skipped', 'inconclusive'].includes(r.model.state(t.id).status)).map(t => t.id), [], r.output);
    assert.equal(r.cases('cucumber', 'Add <a> and <b>').length, 3);
    assert.equal(r.cases('testng', 'addsMany').length, 2);
  });
}

test('a module that does not compile says so, and the others still run', { skip }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-jvm-')));
  try {
    fs.cpSync(path.join(fixtures, 'gradle-app'), path.join(dir, 'gradle-app'), { recursive: true, filter: f => !/[\\/](build|\.gradle)$/.test(f) });
    const broken = path.join(dir, 'gradle-app/junit/src/test/java/samples/CalculatorTest.java');
    fs.writeFileSync(broken, fs.readFileSync(broken, 'utf8').replace('assertEquals(4, 2 + 2);', 'assertEquals(4, 2 + );'));
    const r = await run('gradle-app', { root: dir, only: t => /[\\/](junit|testng)#/.test(t.project) && t.method === 'adds' });
    assert.match(r.outcomes[0].problem!, /^The build failed before any test ran\.\n.*CalculatorTest\.java:\d+: error: illegal start of expression/);
    assert.equal(r.outcomes[1].problem, undefined);
    assert.equal(r.summary('testng')['ShopTest > adds'], 'passed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a debugger can attach to the tests of both build tools', { skip }, async () => {
  const { execFile } = await import('node:child_process');
  for (const build of ['gradle-app', 'maven-app']) {
    const project = findJvmProjects(path.join(fixtures, build)).projects.find(p => p.name === 'junit')!;
    const s = jvmAdapter.scan(project, { projectDirs: [], read: f => fs.readFileSync(f, 'utf8') });
    const model = new TestModel();
    model.setProject(project, s.tests, s.classes);
    const tests = model.allTests().filter(t => t.method === 'adds');
    const resultsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-jvm-')));
    let jdb = '';
    const r = await jvmAdapter.run(project, {
      tests, selectors: model.selectors(project.path, tests), resultsDir, debug: true, env: {}, resources: path.resolve(__dirname, '../../../resources'), signal: new AbortController().signal,
      settings: <T>(_: string, fallback: T) => fallback, onOutput: () => {}, onLive: () => {},
      // The JDK's own debugger stands in for VS Code's.
      startDebugging: async c => {
        const child = execFile('jdb', ['-connect', `com.sun.jdi.SocketAttach:hostname=${c.hostName},port=${c.port}`]);
        child.stdout!.on('data', d => { jdb += d; if (/Breakpoint hit/.test(String(d))) child.stdin!.write('where\ncont\n'); });
        child.stdin!.write('stop in samples.CalculatorTest.adds\ncont\n');
        return { started: true, ended: new Promise<void>(resolve => child.on('exit', () => resolve())) };
      },
    });
    fs.rmSync(resultsDir, { recursive: true, force: true });
    assert.match(jdb, /Breakpoint hit: .*samples\.CalculatorTest\.adds\(\), line=18/, build);
    assert.deepEqual(r.results.map(x => [x.method, x.outcome]), [['adds', 'passed']], build);
  }
});
