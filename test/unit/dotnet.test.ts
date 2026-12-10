import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildFilter, escapeFilterValue } from '../../src/dotnet/filter';
import { isBuildError, parseDebugProcessId, parseLiveLine } from '../../src/dotnet/console';
import { owningProjects } from '../../src/languages/files';
import { linkify, stackLocations } from '../../src/links';
import { methodOf } from '../../src/results';
import { classifyProject, findProjectFiles, projectSourceFiles, readTestProject } from '../../src/dotnet/projects';
import { parseDuration, parseTrx } from '../../src/dotnet/trx';
import { parseXml } from '../../src/dotnet/xml';

const samples = path.resolve(__dirname, '../../../test/fixtures/Samples');

test('finds and classifies the sample test projects', () => {
  const files = findProjectFiles(samples);
  assert.deepEqual(files.map(f => path.relative(samples, f)), [
    'MSTestTests/MSTestTests.csproj', 'NUnitTests/NUnitTests.csproj', 'ReqnrollMSTest/ReqnrollMSTest.csproj',
    'ReqnrollNUnit/ReqnrollNUnit.csproj', 'ReqnrollXUnit/ReqnrollXUnit.csproj', 'XUnitTests/XUnitTests.csproj']);
  assert.deepEqual(files.map(f => readTestProject(f)!.framework), ['mstest', 'nunit', 'mstest', 'nunit', 'xunit', 'xunit']);
  assert.deepEqual(files.map(f => readTestProject(f)!.bdd ?? '-'), ['-', '-', 'reqnroll', 'reqnroll', 'reqnroll', '-']);
  assert.equal(readTestProject(files[2])!.rootNamespace, 'ReqnrollMSTest');
});

test('classifies project files', () => {
  assert.deepEqual(classifyProject('<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Newtonsoft.Json" /></ItemGroup></Project>'), { isTest: false, framework: undefined });
  assert.deepEqual(classifyProject('<Project Sdk="MSTest.Sdk/3.6.0"></Project>'), { isTest: true, framework: 'mstest' });
  assert.deepEqual(classifyProject('<Project><ItemGroup><PackageReference Include="Reqnroll.xUnit" /></ItemGroup></Project>'), { isTest: true, framework: 'xunit', bdd: 'reqnroll' });
  assert.deepEqual(classifyProject('<Project><ItemGroup><PackageReference Include="SpecFlow.NUnit" /></ItemGroup></Project>'), { isTest: true, framework: 'nunit', bdd: 'specflow' });
  assert.deepEqual(classifyProject('<Project><ItemGroup><PackageReference Include="xunit.v3" Version="1" /></ItemGroup></Project>'), { isTest: true, framework: 'xunit' });
  assert.deepEqual(classifyProject('<Project><PropertyGroup><IsTestProject>true</IsTestProject></PropertyGroup></Project>'), { isTest: true, framework: undefined });
  assert.deepEqual(classifyProject('<Project><PropertyGroup><IsTestProject>false</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="NUnit" /></ItemGroup></Project>'), { isTest: false });
});

test('a project owns the C# files under it, except those of nested projects and build output', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-')));
  try {
    const write = (rel: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), ''); };
    ['A/A.csproj', 'A/One.cs', 'A/Sub/Two.cs', 'A/obj/Gen.cs', 'A/bin/X.cs', 'A/Inner/Inner.csproj', 'A/Inner/Three.cs'].forEach(write);
    const dirs = [path.join(dir, 'A'), path.join(dir, 'A/Inner')];
    assert.deepEqual(projectSourceFiles(dirs[0], dirs).map(f => path.relative(dir, f)), ['A/One.cs', 'A/Sub/Two.cs']);
    assert.deepEqual(projectSourceFiles(dirs[1], dirs).map(f => path.relative(dir, f)), ['A/Inner/Three.cs']);
    const projects = dirs.map(d => ({ dir: d }));
    assert.deepEqual(owningProjects(path.join(dir, 'A/Inner/Three.cs'), [...projects, { dir: dirs[1] }]), [projects[1], projects[1]]);
    assert.deepEqual(owningProjects(path.join(dir, 'A/One.cs'), projects), [projects[0]]);
    assert.deepEqual(owningProjects(path.join(dir, 'B/x.cs'), projects), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('builds filters, escaping special characters and shortening long ones', () => {
  assert.equal(escapeFilterValue('A.B(1,2)|x=y'), 'A.B\\(1,2\\)\\|x\\=y');
  assert.equal(buildFilter([]), undefined);
  assert.equal(buildFilter([{ kind: 'test', className: 'N.C', method: 'M' }]), 'FullyQualifiedName=N.C.M');
  assert.equal(buildFilter([{ kind: 'test', className: 'N.C', method: 'M', parameterized: true }]), 'FullyQualifiedName=N.C.M|FullyQualifiedName~N.C.M');
  assert.equal(buildFilter([{ kind: 'class', className: 'N.C+D' }, { kind: 'namespace', namespace: 'N.Sub' }]), 'FullyQualifiedName~N.C+D.|FullyQualifiedName~N.Sub.');
  const many = Array.from({ length: 50 }, (_, i) => ({ kind: 'test' as const, className: `N.C${i % 2}`, method: `Method${i}` }));
  assert.equal(buildFilter(many, 500), 'FullyQualifiedName~N.C0.|FullyQualifiedName~N.C1.');
  const classes = Array.from({ length: 50 }, (_, i) => ({ kind: 'class' as const, className: `N.Long.Name.Class${i}` }));
  assert.equal(buildFilter(classes, 200), 'FullyQualifiedName~N.Long.Name.');
  assert.equal(buildFilter([{ kind: 'class', className: 'Global' }, ...classes], 200), undefined);
});

test('reads console lines while tests run', () => {
  assert.deepEqual(parseLiveLine('  Passed Samples.XUnit.CalculatorTests.AddsMany(a: 1, b: 2, sum: 3) [3 ms]'), { outcome: 'passed', name: 'Samples.XUnit.CalculatorTests.AddsMany(a: 1, b: 2, sum: 3)', durationMs: 3 });
  assert.deepEqual(parseLiveLine('  Failed Fails [< 1 ms]'), { outcome: 'failed', name: 'Fails', durationMs: 0 });
  assert.deepEqual(parseLiveLine('  Skipped Skipped'), { outcome: 'skipped', name: 'Skipped', durationMs: undefined });
  assert.deepEqual(parseLiveLine('  Passed AddsMany (1,2,3) [1,5 s]'), { outcome: 'passed', name: 'AddsMany (1,2,3)', durationMs: 1500 });
  assert.equal(parseLiveLine('     Passed: 4'), undefined);
  assert.equal(parseLiveLine('Test Run Failed.'), undefined);
  assert.equal(parseLiveLine('[xUnit.net 00:00:00.12]     Samples.XUnit.CalculatorTests.Fails [FAIL]'), undefined);
  assert.equal(parseDebugProcessId('Process Id: 17803, Name: dotnet'), 17803);
  assert.equal(isBuildError('/x/A.cs(3,5): error CS1002: ; expected [/x/A.csproj]'), true);
  assert.equal(isBuildError('/x/A.cs(3,5): warning CS0168: unused'), false);
});

test('finds and links stack trace locations', () => {
  const stack = '   at N.C.Fails() in /p/C.cs:line 22\n   at System.Reflection.X()';
  assert.deepEqual(stackLocations(stack), [{ file: '/p/C.cs', line: 22 }]);
  assert.deepEqual(linkify('   at N.C.Fails() in /p/My File.cs:line 22'), [
    { text: '   at N.C.Fails() ' }, { text: 'in ' }, { text: '/p/My File.cs:line 22', file: '/p/My File.cs', line: 22 },
  ]);
  assert.deepEqual(linkify('/p/C.cs(35,0): at X'), [{ text: '/p/C.cs(35,0)', file: '/p/C.cs', line: 35 }, { text: ': at X' }]);
});

test('parses XML with entities, CDATA and namespaces', () => {
  const doc = parseXml('﻿<?xml version="1.0"?><a:r xmlns:a="x"><!-- c --><m k="1 &lt; 2">x &amp; y<![CDATA[<z>]]></m><e/></a:r>');
  const r = doc.children[0];
  assert.equal(r.name, 'r');
  assert.deepEqual(r.children.map(c => c.name), ['m', 'e']);
  assert.equal(r.children[0].attrs.k, '1 < 2');
  assert.equal(r.children[0].text, 'x & y<z>');
});

test('parses durations and method names', () => {
  assert.equal(parseDuration('00:00:00.0012200'), 1.22);
  assert.equal(parseDuration('01:02:03.5'), 3723500);
  assert.equal(parseDuration('1.00:00:00'), 86400000);
  assert.equal(parseDuration('bad'), 0);
  assert.equal(methodOf('AddsMany(1,2,3)'), 'AddsMany');
  assert.equal(methodOf('Generic<Int32>(x)'), 'Generic');
});

const trx = (results: string, definitions: string, summary = '') => `<?xml version="1.0" encoding="utf-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>${results}</Results><TestDefinitions>${definitions}</TestDefinitions><ResultSummary outcome="Failed">${summary}</ResultSummary></TestRun>`;

test('reads TRX results for xUnit theories, NUnit cases and failures', () => {
  const run = parseTrx(trx(`
    <UnitTestResult testId="1" testName="Samples.XUnit.C.AddsMany(a: 2, b: 2, sum: 5)" duration="00:00:00.0012200" outcome="Failed">
      <Output><StdOut>hello</StdOut><ErrorInfo><Message>Assert.Equal() Failure
Expected: 5</Message><StackTrace>   at Samples.XUnit.C.AddsMany() in /p/C.cs:line 35</StackTrace></ErrorInfo></Output>
    </UnitTestResult>
    <UnitTestResult testId="2" testName="AddsMany(1,2,3)" duration="00:00:00.001" outcome="Passed" />
    <UnitTestResult testId="3" testName="Skipped" duration="00:00:00" outcome="NotExecuted"><Output><ErrorInfo><Message>Not ready</Message></ErrorInfo></Output></UnitTestResult>`, `
    <UnitTest name="Samples.XUnit.C.AddsMany(a: 2, b: 2, sum: 5)" id="1"><TestMethod className="Samples.XUnit.C" name="AddsMany" /></UnitTest>
    <UnitTest name="AddsMany(1,2,3)" id="2"><TestMethod className="Samples.NUnit.C" name="AddsMany(1,2,3)" /></UnitTest>
    <UnitTest name="Skipped" id="3"><TestMethod className="Samples.MSTest.C" name="Skipped" /></UnitTest>`,
    `<Output><StdOut>run says hi</StdOut></Output><RunInfos><RunInfo outcome="Warning"><Text>No test matches</Text></RunInfo></RunInfos>`));
  assert.deepEqual(run.results.map(r => [r.className, r.method, r.displayName, r.outcome]), [
    ['Samples.XUnit.C', 'AddsMany', 'AddsMany(a: 2, b: 2, sum: 5)', 'failed'],
    ['Samples.NUnit.C', 'AddsMany', 'AddsMany(1,2,3)', 'passed'],
    ['Samples.MSTest.C', 'Skipped', 'Skipped', 'skipped'],
  ]);
  assert.equal(run.results[0].message, 'Assert.Equal() Failure\nExpected: 5');
  assert.equal(run.results[0].stdout, 'hello');
  assert.equal(run.results[0].durationMs, 1.22);
  assert.match(run.results[0].stackTrace!, /line 35$/);
  assert.equal(run.results[2].message, 'Not ready');
  assert.deepEqual(run.messages, ['run says hi', 'Warning: No test matches']);
});

test('reads data-driven MSTest results nested as inner results', () => {
  const run = parseTrx(trx(`
    <UnitTestResult testId="1" testName="Rows" outcome="Failed" duration="00:00:00.01">
      <InnerResults>
        <UnitTestResult testId="1" testName="Rows (1)" outcome="Passed" duration="00:00:00.001" />
        <UnitTestResult testId="1" testName="Rows (2)" outcome="Failed" duration="00:00:00.002" />
      </InnerResults>
    </UnitTestResult>`, `<UnitTest name="Rows" id="1"><TestMethod className="N.C" name="Rows" /></UnitTest>`));
  assert.deepEqual(run.results.map(r => [r.method, r.displayName, r.outcome]), [['Rows', 'Rows (1)', 'passed'], ['Rows', 'Rows (2)', 'failed']]);
});
