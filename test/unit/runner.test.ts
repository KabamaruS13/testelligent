import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildFilter } from '../../src/dotnet/filter';
import { runProject, buildProject, testArgs } from '../../src/dotnet/runner';
import { featureTests, parseFeature } from '../../src/bdd/gherkin';
import { scanCSharp } from '../../src/dotnet/csharp';
import { TestModel, caseLabel } from '../../src/model';
import type { LiveResult } from '../../src/dotnet/output';

/** Runs the real sample projects with `dotnet test`. Set TESTELLIGENT_SKIP_DOTNET=1 to skip. */
const samples = path.resolve(__dirname, '../../../test/fixtures/Samples');
const dotnet = process.env.DOTNET ?? 'dotnet';
const skip = !!process.env.TESTELLIGENT_SKIP_DOTNET && 'TESTELLIGENT_SKIP_DOTNET is set';
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testelligent-run-')));

before(() => {
  if (!skip) execFileSync(dotnet, ['build', path.join(samples, 'Samples.slnx'), '-nologo', '-v', 'q'], { stdio: 'pipe' });
});

test('passes arguments for a filtered run without building', () => {
  assert.deepEqual(testArgs({ project: 'p.csproj', resultsDir: '/r', build: false, filter: 'A|B' }),
    ['test', 'p.csproj', '--logger', 'trx', '--logger', 'console;verbosity=detailed', '--results-directory', '/r', '--no-build', '--filter', 'A|B']);
});

for (const [project, names] of [
  ['XUnitTests', ['Adds', 'AddsMany(a: 1, b: 2, sum: 3)', 'AddsMany(a: 2, b: 2, sum: 5)', 'Fails', 'InnerPasses', 'ReadsEnvironment', 'Skipped']],
  ['NUnitTests', ['Adds', 'AddsMany(1,2,3)', 'AddsMany(2,2,5)', 'Fails', 'ReadsEnvironment', 'Skipped']],
  ['MSTestTests', ['Adds', 'AddsMany (1,2,3)', 'AddsMany (2,2,5)', 'Fails', 'ReadsEnvironment', 'Skipped']],
] as const) {
  test(`runs the ${project} sample with environment variables`, { skip }, async () => {
    const dir = tmp();
    try {
      const live: LiveResult[] = [];
      const r = await runProject({
        dotnet, project: path.join(samples, project, `${project}.csproj`), env: { TESTELLIGENT_SAMPLE: 'on' }, resultsDir: dir,
        build: false, debug: false, onLive: l => live.push(l),
      });
      assert.equal(r.cancelled, false);
      assert.equal(r.exitCode, 1); // some sample tests fail on purpose
      const byName = Object.fromEntries(r.trx.results.map(x => [x.displayName.replace(/^.*CalculatorTests(\+Nested)?\./, ''), x]));
      assert.deepEqual(Object.keys(byName).sort(), [...names].sort());
      assert.equal(byName.Adds.outcome, 'passed');
      assert.match(byName.Adds.stdout ?? '', /adding 2 and 2/);
      assert.equal(byName.Fails.outcome, 'failed');
      assert.match(byName.Fails.stackTrace ?? '', /CalculatorTests\.cs:line \d+/);
      assert.equal(byName.Skipped.outcome, 'skipped');
      assert.equal(byName.ReadsEnvironment.outcome, 'passed', 'environment variable reaches the test');
      assert.ok(r.trx.results.every(x => x.method && x.className.startsWith('Samples.')));
      assert.equal(live.length, names.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('runs only the tests a filter selects', { skip }, async () => {
  const dir = tmp();
  try {
    const filter = buildFilter([{ kind: 'test', className: 'Samples.NUnit.CalculatorTests', method: 'AddsMany', parameterized: true }, { kind: 'test', className: 'Samples.NUnit.CalculatorTests', method: 'Adds' }]);
    const r = await runProject({ dotnet, project: path.join(samples, 'NUnitTests/NUnitTests.csproj'), env: {}, resultsDir: dir, build: false, debug: false, filter });
    assert.deepEqual(r.trx.results.map(x => x.displayName).sort(), ['Adds', 'AddsMany(1,2,3)', 'AddsMany(2,2,5)']);
    const dir2 = tmp();
    const r2 = await runProject({ dotnet, project: path.join(samples, 'XUnitTests/XUnitTests.csproj'), env: {}, resultsDir: dir2, build: false, debug: false, filter: buildFilter([{ kind: 'class', className: 'Samples.XUnit.CalculatorTests+Nested' }]) });
    fs.rmSync(dir2, { recursive: true, force: true });
    assert.deepEqual(r2.trx.results.map(x => `${x.className}.${x.method}`), ['Samples.XUnit.CalculatorTests+Nested.InnerPasses']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cancelling stops the run', { skip }, async () => {
  const dir = tmp();
  try {
    const controller = new AbortController();
    const started = Date.now();
    const p = runProject({ dotnet, project: path.join(samples, 'XUnitTests/XUnitTests.csproj'), env: {}, resultsDir: dir, build: false, debug: true, signal: controller.signal,
      onDebugProcess: () => controller.abort() });
    const r = await p;
    assert.equal(r.cancelled, true);
    assert.ok(Date.now() - started < 20_000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports build errors', { skip }, async () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'Broken.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup></Project>');
    fs.writeFileSync(path.join(dir, 'Broken.cs'), 'class Broken { void M() { int x = } }');
    const r = await buildProject({ dotnet, project: path.join(dir, 'Broken.csproj'), env: {} });
    assert.notEqual(r.exitCode, 0);
    assert.ok(r.errors.some(e => /Broken\.cs\(\d+,\d+\): error CS/.test(e)), r.errors.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const project of ['ReqnrollXUnit', 'ReqnrollNUnit', 'ReqnrollMSTest']) {
  test(`${project}: feature files name the same tests Reqnroll generated`, { skip }, () => {
    for (const rel of ['Features/Calculator.feature', 'Features/Math/Rounding.feature']) {
      const file = path.join(samples, project, rel);
      const fromFeature = featureTests(parseFeature(fs.readFileSync(file, 'utf8'))!, project, path.dirname(rel).split('/'));
      const generated = scanCSharp(fs.readFileSync(file + '.cs', 'utf8'));
      assert.deepEqual(fromFeature.tests.map(t => `${t.className}.${t.method}`), generated.tests.map(t => `${t.className}.${t.method}`), rel);
      assert.deepEqual(fromFeature.tests.map(t => t.parameterized), generated.tests.map(t => t.parameterized), rel);
    }
  });

  test(`${project}: runs scenarios and matches every result to a scenario and example row`, { skip }, async () => {
    const dir = tmp();
    try {
      const proj = path.join(samples, project, `${project}.csproj`);
      const m = new TestModel();
      const features = ['Features/Calculator.feature', 'Features/Math/Rounding.feature'].map(rel => {
        const file = path.join(samples, project, rel);
        return { file, f: featureTests(parseFeature(fs.readFileSync(file, 'utf8'))!, project, path.dirname(rel).split('/')) };
      });
      m.setProject({ path: proj, name: project, bdd: 'reqnroll' }, features.flatMap(x => x.f.tests.map(t => ({ ...t, file: x.file }))),
        features.map(x => ({ className: x.f.className, file: x.file, line: x.f.line, column: x.f.column, title: x.f.title })));
      const live: string[] = [];
      const r = await runProject({ dotnet, project: proj, env: { TESTELLIGENT_SAMPLE: 'on' }, resultsDir: dir, build: false, debug: false,
        onLive: l => { const t = m.matchLive(l.name, m.allTests()); if (t) live.push(t.method); } });
      m.applyResults(proj, r.trx.results, m.allTests());
      assert.ok(m.allTests().every(t => !t.fromResults), 'no result is left unmatched');
      const state = (method: string) => m.state(m.allTests().find(t => t.method === method)!.id);
      assert.equal(state('AddTwoNumbers').status, 'passed');
      assert.equal(state('AddingGoesWrong').status, 'failed');
      assert.equal(state('NotReadyYet').status, 'skipped');
      assert.equal(state('ReadsTheEnvironment').status, 'passed');
      assert.equal(state('_2_5RoundsTo2').status, 'passed');
      assert.equal(state('AddTwoNumbers').results.length, 1);
      const outline = m.allTests().find(t => t.method === 'AddAAndB')!;
      assert.deepEqual(state('AddAAndB').results.map(x => `${caseLabel(x.name, outline)} ${x.outcome}`).sort(),
        ['a: -1, b: -2, sum: -3 passed', 'a: 1, b: 2, sum: 3 passed', 'a: 2, b: 2, sum: 5 failed']);
      assert.equal(new Set(live).size, 9, `live lines matched: ${[...new Set(live)].join(', ')}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('filters a Reqnroll scenario and an outline in NUnit', { skip }, async () => {
  const dir = tmp();
  try {
    const filter = buildFilter([
      { kind: 'test', className: 'ReqnrollNUnit.Features.CalculatorFeature', method: 'AddAAndB', parameterized: true },
      { kind: 'test', className: 'ReqnrollNUnit.Features.Math.RoundingPrecisionV2Feature', method: '_2_5RoundsTo2' },
    ]);
    const r = await runProject({ dotnet, project: path.join(samples, 'ReqnrollNUnit/ReqnrollNUnit.csproj'), env: {}, resultsDir: dir, build: false, debug: false, filter });
    assert.deepEqual(r.trx.results.map(x => x.method).sort(), ['AddAAndB', 'AddAAndB', 'AddAAndB', '_2_5RoundsTo2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
