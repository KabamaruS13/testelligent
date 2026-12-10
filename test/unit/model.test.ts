import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanCSharp } from '../../src/dotnet/csharp';
import { classNameOf, parseRef, refToString, splitClassName, TestModel, type Ref } from '../../src/model';
import { Sessions, mergeEnv } from '../../src/sessions';
import { buildTree, allStatuses, walk, type ViewNode } from '../../src/tree';

const src = `
namespace App.Tests;
public class Math
{
    [Fact, Trait("Category", "Fast")] public void Adds() {}
    [Fact] public void Fails() {}
    [Theory, InlineData(1), InlineData(2)] public void Many(int x) {}
    public class Inner { [Fact] public void Deep() {} }
}
public class Text { [Fact] public void Trims() {} }`;

function model() {
  const m = new TestModel();
  m.setProject({ path: '/w/App.Tests/App.Tests.csproj', name: 'App.Tests', framework: 'xunit' }, scanCSharp(src).tests.map(t => ({ ...t, file: '/w/App.Tests/Math.cs' })));
  m.setProject({ path: '/w/Other/Other.csproj', name: 'Other', framework: 'nunit' }, scanCSharp('namespace O { public class C { [Test] public void T() {} } }').tests.map(t => ({ ...t, file: '/w/Other/C.cs' })));
  return m;
}
const P = '/w/App.Tests/App.Tests.csproj';
const outline = (nodes: ViewNode[], depth = 0): string[] => nodes.flatMap(n => [`${'  '.repeat(depth)}${n.label} [${n.status}]`, ...outline(n.children ?? [], depth + 1)]);

test('refs round-trip and split class names', () => {
  const refs: Ref[] = [
    { kind: 'project', project: P }, { kind: 'namespace', project: P, namespace: 'App.Tests' }, { kind: 'class', project: P, className: 'App.Tests.Math+Inner' },
    { kind: 'test', id: `${P}|App.Tests.Math.Adds` }, { kind: 'case', id: `${P}|App.Tests.Math.Many`, name: 'Many(x: 1)' }, { kind: 'category', category: 'Fast' }, { kind: 'all' },
  ];
  for (const r of refs) assert.deepEqual(parseRef(refToString(r)), r);
  assert.deepEqual(splitClassName('A.B.Outer+Inner'), { namespace: 'A.B', classPath: ['Outer', 'Inner'] });
  assert.deepEqual(splitClassName('Global'), { namespace: '', classPath: ['Global'] });
});

test('resolves refs to tests and computes the smallest filter selectors', () => {
  const m = model();
  const cls = m.resolve([{ kind: 'class', project: P, className: 'App.Tests.Math' }]);
  assert.deepEqual(cls.map(t => t.method), ['Adds', 'Fails', 'Many', 'Deep']);
  assert.deepEqual(m.resolve([{ kind: 'category', category: 'Fast' }]).map(t => t.method), ['Adds']);
  assert.deepEqual(m.resolve([{ kind: 'category', category: '' }]).length, 5);
  assert.equal(m.selectors(P, m.projectTests(P)), undefined);
  assert.deepEqual(m.selectors(P, cls), [{ kind: 'class', className: 'App.Tests.Math' }, { kind: 'class', className: 'App.Tests.Math+Inner' }]);
  assert.deepEqual(m.selectors(P, cls.slice(0, 1)), [{ kind: 'test', className: 'App.Tests.Math', method: 'Adds', parameterized: false }]);
  assert.deepEqual(m.resolve([{ kind: 'project', project: P }], [{ kind: 'class', project: P, className: 'App.Tests.Math' }]).map(t => t.method), ['Trims']);
});

test('applies results: cases, unknown tests, missing results', () => {
  const m = model();
  const ran = m.projectTests(P);
  m.setStatus(ran.map(t => t.id), 'running');
  m.applyResults(P, [
    { className: 'App.Tests.Math', method: 'Adds', displayName: 'Adds', outcome: 'passed', durationMs: 2 },
    { className: 'App.Tests.Math', method: 'Fails', displayName: 'Fails', outcome: 'failed', durationMs: 1, message: 'boom' },
    { className: 'App.Tests.Math', method: 'Many', displayName: 'Many(x: 1)', outcome: 'passed', durationMs: 1 },
    { className: 'App.Tests.Math', method: 'Many', displayName: 'Many(x: 2)', outcome: 'failed', durationMs: 3 },
    { className: 'App.Tests.Math+Inner', method: 'Deep', displayName: 'Deep', outcome: 'skipped', durationMs: 0 },
    { className: 'App.Tests.Derived', method: 'Inherited', displayName: 'Inherited', outcome: 'passed', durationMs: 5 },
  ], ran, 1000);
  assert.equal(m.state(`${P}|App.Tests.Math.Many`).status, 'failed');
  assert.equal(m.state(`${P}|App.Tests.Math.Many`).durationMs, 4);
  assert.equal(m.state(`${P}|App.Tests.Text.Trims`).status, 'inconclusive');
  const inherited = m.test(`${P}|App.Tests.Derived.Inherited`)!;
  assert.equal(inherited.fromResults, true);
  assert.equal(inherited.namespace, 'App.Tests');

  const tree = buildTree(m.allTests(), m, { groupBy: 'project', filter: allStatuses, search: '' });
  assert.deepEqual(outline(tree), [
    'App.Tests [failed]',
    '  App.Tests [failed]',
    '    Derived [passed]',
    '      Inherited [passed]',
    '    Math [failed]',
    '      Inner [skipped]',
    '        Deep [skipped]',
    '      Adds [passed]',
    '      Fails [failed]',
    '      Many [failed]',
    '        Many(x: 1) [passed]',
    '        Many(x: 2) [failed]',
    '    Text [inconclusive]',
    '      Trims [inconclusive]',
    'Other [none]',
    '  O [none]',
    '    C [none]',
    '      T [none]',
  ]);
  assert.equal(tree[0].tests, 6);
  assert.equal(tree[0].detail, 'xUnit');

  // A source rescan keeps tests known only from results.
  m.setProject({ path: P, name: 'App.Tests' }, scanCSharp(src).tests.map(t => ({ ...t, file: '/w/App.Tests/Math.cs' })));
  assert.ok(m.test(`${P}|App.Tests.Derived.Inherited`));

  // Live results then a cancelled run restore the old state.
  m.setStatus([`${P}|App.Tests.Math.Adds`], 'running');
  m.applyLive(m.test(`${P}|App.Tests.Math.Adds`)!, 'failed');
  assert.equal(m.state(`${P}|App.Tests.Math.Adds`).status, 'failed');
  m.restore([`${P}|App.Tests.Math.Adds`]);
  assert.equal(m.state(`${P}|App.Tests.Math.Adds`).status, 'passed');

  m.markOutdated('/w/App.Tests/Math.cs');
  assert.equal(m.state(`${P}|App.Tests.Math.Adds`).outdated, true);
  assert.equal(m.state(`${P}|App.Tests.Derived.Inherited`).outdated, undefined);

  const copy = new TestModel();
  copy.load(JSON.parse(JSON.stringify(m.snapshot())));
  assert.equal(copy.state(`${P}|App.Tests.Math.Many`).results.length, 2);
});

test('matches console names to tests', () => {
  const m = model();
  const tests = m.allTests();
  assert.equal(m.matchLive('App.Tests.Math.Many(x: 1)', tests)?.method, 'Many');
  assert.equal(m.matchLive('App.Tests.Math+Inner.Deep', tests)?.method, 'Deep');
  assert.equal(m.matchLive('Trims', tests)?.method, 'Trims');
  assert.equal(m.matchLive('Many (1)', tests)?.method, 'Many');
  assert.equal(m.matchLive('Unknown', tests), undefined);
});

test('groups by namespace, category, outcome and flat; filters and searches', () => {
  const m = model();
  m.applyResults(P, [{ className: 'App.Tests.Math', method: 'Fails', displayName: 'Fails', outcome: 'failed', durationMs: 1 }], []);
  const all = m.allTests();
  const labels = (nodes: ViewNode[]) => nodes.map(n => n.label);
  assert.deepEqual(labels(buildTree(all, m, { groupBy: 'namespace', filter: allStatuses, search: '' })), ['App.Tests', 'O']);
  const cats = buildTree(all, m, { groupBy: 'category', filter: allStatuses, search: '' });
  assert.deepEqual(labels(cats), ['(No category)', 'Fast']);
  assert.deepEqual(labels(cats[1].children!), ['App.Tests.Math']);
  const outcome = buildTree(all, m, { groupBy: 'outcome', filter: allStatuses, search: '' });
  assert.deepEqual(outcome.map(n => `${n.label} ${n.tests}`), ['Failed 1', 'Not run 5']);
  assert.equal(outcome[0].testIds!.length, 1);
  assert.deepEqual(labels(buildTree(all, m, { groupBy: 'flat', filter: allStatuses, search: 'math.a' })), ['App.Tests.Math.Adds']);
  const failedOnly = buildTree(all, m, { groupBy: 'project', filter: { passed: false, failed: true, skipped: false, none: false }, search: '' });
  assert.deepEqual([...walk(failedOnly)].map(n => n.label), ['App.Tests', 'App.Tests', 'Math', 'Fails']);
  // Ids are unique even when a test shows under two categories.
  const ids = [...walk(cats)].map(n => n.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('sessions: create, reuse unless locked, rename, close, env', () => {
  const s = new Sessions();
  const a = s.sessionForRun(['t:1'], 'Adds');
  assert.equal(a.name, 'Adds');
  assert.equal(s.active, a);
  const again = s.sessionForRun(['t:2'], 'Fails');
  assert.equal(again, a);
  assert.deepEqual(a.refs, ['t:2']);
  s.rename(a.id, 'Mine');
  s.sessionForRun(['t:3'], 'Other');
  assert.equal(a.name, 'Mine');
  s.setLocked(a.id, true);
  const b = s.sessionForRun(['t:4'], 'Fourth');
  assert.notEqual(b, a);
  assert.deepEqual(a.refs, ['t:3']);
  s.append(b.id, ['t:4', 't:5']);
  assert.deepEqual(b.refs, ['t:4', 't:5']);
  s.remove(b.id, ['t:4']);
  assert.deepEqual(b.refs, ['t:5']);

  s.setEnv('workspace', [{ name: 'A', value: '1', enabled: true }, { name: 'B', value: '2', enabled: true }, { name: 'C', value: '3', enabled: false }]);
  s.setEnv(b.id, [{ name: 'B', value: 'session', enabled: true }, { name: '', value: 'x', enabled: true }]);
  assert.deepEqual(s.envFor(b.id), { A: '1', B: 'session' });
  assert.deepEqual(s.envFor(undefined), { A: '1', B: '2' });
  assert.deepEqual(mergeEnv([{ name: ' X ', value: 'y', enabled: true }]), { X: 'y' });

  const restored = new Sessions(JSON.parse(JSON.stringify(s.toJSON())));
  assert.equal(restored.all.length, 2);
  assert.equal(restored.active?.id, b.id);
  restored.close(b.id);
  assert.equal(restored.active?.id, a.id);
  restored.close(a.id);
  assert.equal(restored.active, undefined);
  assert.equal(new Sessions({ sessions: [], active: 'gone' }).active, undefined);
});

test('tests outside any class sit directly under their file', () => {
  const m = new TestModel();
  const project = '/w/pkg';
  const make = (namespace: string, classPath: string[], method: string, line: number) => ({
    namespace, classPath, className: classNameOf(namespace, classPath), method, file: `/w/pkg/${namespace}`, line, column: 0, categories: [], parameterized: false });
  m.setProject({ path: project, name: 'pkg', language: 'python', fileNamespaces: true, file: '/w/pkg/pyproject.toml' }, [
    make('tests/test_a.py', [], 'test_loose', 1), make('tests/test_a.py', ['TestBox'], 'test_open', 4), make('', [], 'test_root', 1)]);
  const tree = (groupBy: 'project' | 'outcome') => buildTree(m.allTests(), m, { groupBy, filter: allStatuses, search: '' });
  assert.deepEqual(outline(tree('project')), [
    'pkg [none]', '  tests/test_a.py [none]', '    TestBox [none]', '      test_open [none]', '    test_loose [none]', '  test_root [none]']);
  const file = tree('project')[0].children![0];
  assert.equal(file.isFile, true);
  assert.equal(file.canOpen, true);
  assert.ok(outline(tree('outcome')).includes('  tests/test_a.py › test_loose [none]'));
  // Results can name a group whose titles contain dots, which the class name alone could not be split back into.
  m.applyResults(project, [{ className: classNameOf('a.test.ts', ['v1.2', 'x']), namespace: 'a.test.ts', classPath: ['v1.2', 'x'], method: 'adds 1.5', displayName: 'adds 1.5', outcome: 'passed', durationMs: 1, file: '/w/pkg/a.test.ts', line: 3 }], []);
  const t = m.allTests().find(x => x.method === 'adds 1.5')!;
  assert.deepEqual([t.namespace, t.classPath, t.line, t.parameterized], ['a.test.ts', ['v1.2', 'x'], 3, false]);
});
