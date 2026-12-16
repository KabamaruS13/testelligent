import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { adapters } from '../../src/languages';
import type { Settings } from '../../src/languages/adapter';
import { listFiles } from '../../src/languages/files';
import { TestModel } from '../../src/model';
import { checkFile, discoveryReport, explainFile, type Found, type ReportContext } from '../../src/report';

const fixtures = path.resolve(__dirname, '../../../test/fixtures');
const none: Settings = (_, fallback) => fallback;

/** Finds and scans everything under a folder as the extension does, noting which files the scans read. */
function discover(roots: string[], settings: Settings = none, off: string[] = []) {
  const model = new TestModel();
  const notes = new Map<string, string[]>();
  const readFor = new Map<string, Set<string>>();
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  const found: Found[] = adapters.filter(a => !off.includes(a.id)).map(adapter => {
    const all = roots.map(r => adapter.findProjects(r, settings));
    return { adapter, projects: all.flatMap(r => r.projects), projectDirs: all.flatMap(r => r.projectDirs) };
  });
  for (const f of found) {
    const seen = new Set<string>();
    readFor.set(f.adapter.id, seen);
    for (const p of f.projects) {
      const r = f.adapter.scan(p, { projectDirs: f.projectDirs, read: x => { seen.add(x); return read(x); } });
      model.setProject({ path: p.path, name: p.name, language: f.adapter.id, framework: p.framework, dir: p.dir, file: p.file }, r.tests, r.classes);
      notes.set(p.path, r.notes);
    }
  }
  const context: ReportContext = { adapters, off, found, notes, model, roots, settings, read };
  return { context, found, readFor, model };
}

function temporary<T>(files: Record<string, string>, body: (dir: string) => T): T {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-report-')));
  try {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    return body(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

for (const sample of ['Samples', 'Python', 'JavaScript', 'Java', 'Swift', 'Go', '.']) {
  test(`explanations agree with discovery for every file of ${sample === '.' ? 'all samples together' : sample}`, () => {
    const root = path.join(fixtures, sample);
    const { context, found, readFor, model } = discover([root]);
    const wrong: string[] = [];
    let passed = 0;
    for (const f of found) {
      const files = listFiles(root, n => f.adapter.extensions.includes(path.extname(n)), { skip: new Set(['node_modules', '.build']) });
      for (const file of files) {
        const checks = checkFile(file, f.adapter, root, f, context);
        if (checks.passed !== readFor.get(f.adapter.id)!.has(file)) wrong.push(`${f.adapter.id} ${path.relative(root, file)}: explained as ${checks.passed}, ${JSON.stringify(checks.list.at(-1))}`);
        if (checks.passed) {
          passed++;
          if (!f.projects.some(p => p.path === checks.project)) wrong.push(`${file}: no project ${checks.project}`);
          const others = model.allTests().filter(t => t.file === file && t.project !== checks.project && model.projects.get(t.project)?.language === f.adapter.id);
          if (others.length) wrong.push(`${file}: listed under ${others[0].project}, explained as ${checks.project}`);
        } else if (checks.list.at(-1)?.ok !== false) wrong.push(`${file}: no reason`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.ok(passed > 2);
    // Every listed test's file says so.
    for (const file of new Set(model.allTests().map(t => t.file!))) assert.match(explainFile(file, context).summary, /^Its .* listed under /, file);
  });
}

test('reports every project with its rules and files', () => {
  const { context } = discover([fixtures]);
  const report = discoveryReport(context);
  assert.deepEqual(report.languages.map(l => l.id), ['dotnet', 'python', 'javascript', 'java', 'swift', 'go']);
  const all = report.languages.flatMap(l => l.projects);
  assert.ok(all.every(p => p.rules.length && p.rules.every(r => r.name && r.values.length && r.source.label)), JSON.stringify(all.find(p => !p.rules.length)));
  assert.ok(all.every(p => p.files.reduce((n, f) => n + f.tests, 0) === p.tests));
  const pw = all.find(p => p.name === 'playwright-app (playwright: integration)')!;
  assert.deepEqual(pw.rules.map(r => [r.name, r.values, r.source.label]), [
    ['Framework', ['Playwright Test'], 'playwright.integration.config.js'], ['Test folders', ['integration'], 'playwright.integration.config.js'], ['Test files', ['**/*.check.js'], 'playwright.integration.config.js']]);
  assert.deepEqual(pw.files.map(f => [f.shown, f.tests]), [['integration/login.check.js', 2]]);
});

test('says why files are not listed', () => {
  temporary({
    'web/package.json': '{"name":"web","devDependencies":{"jest":"1","@playwright/test":"1"}}',
    'web/jest.config.js': "module.exports = { testMatch: ['**/unit/**/*.js'] };",
    'web/playwright.config.js': "module.exports = { testDir: './e2e', testIgnore: '**/old/**' };",
    'web/unit/a.js': "it('a', () => {});", 'web/unit/empty.js': 'const a = 1;', 'web/src/b.test.js': "it('b', () => {});",
    'web/e2e/c.js': "const { test } = require('./fixtures');", 'web/e2e/old/d.spec.js': "const { test } = require('./fixtures');",
    'web/build/e.test.js': '', 'web/f.test.js': "import test from 'node:test';",
    'py/pytest.ini': '[pytest]\npython_files = check_*.py\ntestpaths = checks\n', 'py/checks/check_a.py': 'def test_a(): pass\n', 'py/checks/test_b.py': 'def test_b(): pass\n', 'py/check_c.py': 'def test_c(): pass\n',
    'net/App.csproj': '<Project/>', 'net/A.cs': '', 'fs/T.fsproj': '', 'fs/A.fs': '',
    'go/go.mod': 'module x\n', 'go/a_test.go': 'package x\nimport "testing"\nfunc TestA(t *testing.T) {}\n', 'go/b.go': 'package x\n', 'go/_c/c_test.go': 'package c\n',
    'jvm/build.gradle': '', 'jvm/src/main/java/A.java': '', 'jvm/src/test/java/B.java': 'class B {}',
    'swift/Package.swift': 'let package = Package(name: "S", targets: [.testTarget(name: "STests")])', 'swift/Tests/STests/A.swift': '@Test func a() {}', 'swift/Sources/B.swift': '',
    'x.feature': 'Feature: x\n  Scenario: y\n    Given z\n', 'x.rb': '',
  }, dir => {
    const { context } = discover([dir]);
    const why = (f: string) => { const r = explainFile(path.join(dir, f), context); return [r.summary, ...r.answers.flatMap(a => a.checks.filter(c => !c.ok).map(c => c.hint)).filter(Boolean).slice(0, 1)]; };
    assert.deepEqual(why('web/unit/a.js'), ['Its test is listed under web.']);
    assert.match(why('web/unit/empty.js')[0]!, /^Not listed\. No tests were found in it\.$/);
    assert.equal(why('web/src/b.test.js')[0], "Not listed. Its path does not match Jest's test files: **/unit/**/*.js (jest.config.js).");
    // Both the unit test framework and Playwright say why they leave it.
    const c = explainFile(path.join(dir, 'web/e2e/c.js'), context).answers[0].checks.filter(x => !x.ok).map(x => x.text);
    assert.deepEqual(c, ["Its path does not match Jest's test files: **/unit/**/*.js (jest.config.js).", 'web/playwright.config.js takes files named *.test.*, *.spec.*.']);
    assert.ok(explainFile(path.join(dir, 'web/e2e/old/d.spec.js'), context).answers[0].checks.some(x => x.text === 'web/playwright.config.js leaves it out with testIgnore (**/old/**).'));
    assert.equal(why('web/build/e.test.js')[0], 'Not listed. The folder "build" is left out.');
    assert.match(why('web/f.test.js')[0]!, /node:test/);
    assert.equal(why('py/checks/check_a.py')[0], 'Its test is listed under py.');
    assert.equal(why('py/checks/test_b.py')[0], 'Not listed. Its name does not match check_*.py (python_files in pytest.ini).');
    assert.equal(why('py/check_c.py')[0], 'Not listed. check_c.py is outside checks (testpaths in pytest.ini).');
    assert.equal(why('net/A.cs')[0], 'Not listed. App.csproj is not a test project.');
    assert.equal(why('fs/A.fs')[0], 'Not listed. Only C# tests are supported.');
    assert.equal(why('go/b.go')[0], 'Not listed. Its name does not end in _test.go.');
    assert.equal(why('go/_c/c_test.go')[0], 'Not listed. It is in a folder whose name starts with _, which Go leaves out.');
    assert.equal(why('jvm/src/main/java/A.java')[0], 'Not listed. src/main is not a folder for tests.');
    assert.match(why('jvm/src/test/java/B.java')[0]!, /No file in src\/test uses JUnit/);
    assert.equal(why('swift/Sources/B.swift')[0], 'Not listed. It is in none of the test targets: STests (Tests/STests).');
    assert.equal(why('x.rb')[0], 'Testelligent has no tests to look for in .rb files.');
    assert.equal(explainFile('/elsewhere/a.py', context).summary, 'It is outside the folders open in VS Code, so it is not searched.');
    assert.equal(why('x.feature')[0], 'Not listed. None of the languages in this workspace takes it.');
  });
});

test('shows settings as a source, and languages that are switched off', () => {
  temporary({ 'package.json': '{"devDependencies":{"jest":"1"}}', 'a.test.js': "it('a', () => {});", 'test_a.py': 'def test_a(): pass\n', 'b/go.mod': 'module b\n', 'x.feature': '' }, dir => {
    const values: Record<string, unknown> = { 'javascript.extraArguments': { jest: ['--ci'] }, 'python.framework': 'pytest' };
    const settings: Settings = <T>(k: string, fallback: T) => (k in values ? values[k] as T : fallback);
    const { context } = discover([dir, path.join(dir, 'b')], settings, ['go']);
    const { languages } = discoveryReport(context);
    const rule = (id: string, name: string) => languages.find(l => l.id === id)!.projects[0].rules.find(r => r.name === name);
    assert.deepEqual(rule('javascript', 'Extra arguments for runs'), { name: 'Extra arguments for runs', values: ['--ci'], source: { kind: 'setting', label: 'testelligent.javascript.extraArguments', setting: 'javascript.extraArguments' } });
    assert.equal(rule('python', 'Framework')!.source.kind, 'setting');
    assert.ok(languages.find(l => l.id === 'go')!.off);
    assert.deepEqual(explainFile(path.join(dir, 'x.feature'), context).answers.map(a => a.language), ['Python', 'JavaScript and TypeScript', 'Go']);
    assert.equal(explainFile(path.join(dir, 'b/x_test.go'), context).summary, 'Not listed. Go is switched off.');
  });
});
