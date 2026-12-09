import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scanCSharp, tokenize } from '../../src/dotnet/csharp';

const samples = path.resolve(__dirname, '../../../test/fixtures/Samples');
const names = (src: string) => scanCSharp(src).tests.map(t => `${t.className}.${t.method}`);

test('finds the xUnit sample tests with lines, categories and theories', () => {
  const r = scanCSharp(fs.readFileSync(path.join(samples, 'XUnitTests/CalculatorTests.cs'), 'utf8'));
  assert.deepEqual(r.tests.map(t => `${t.className}.${t.method}`), [
    'Samples.XUnit.CalculatorTests.Adds',
    'Samples.XUnit.CalculatorTests.Fails',
    'Samples.XUnit.CalculatorTests.Skipped',
    'Samples.XUnit.CalculatorTests.AddsMany',
    'Samples.XUnit.CalculatorTests.ReadsEnvironment',
    'Samples.XUnit.CalculatorTests+Nested.InnerPasses',
  ]);
  const fails = r.tests.find(t => t.method === 'Fails')!;
  assert.equal(fails.line, 19);
  assert.deepEqual(fails.categories, ['Slow']);
  assert.equal(r.tests.find(t => t.method === 'AddsMany')!.parameterized, true);
  assert.equal(r.tests.find(t => t.method === 'Adds')!.parameterized, false);
  assert.deepEqual(r.classes.map(c => c.className), ['Samples.XUnit.CalculatorTests', 'Samples.XUnit.CalculatorTests+Nested']);
});

test('finds the NUnit sample tests in a block namespace', () => {
  const r = scanCSharp(fs.readFileSync(path.join(samples, 'NUnitTests/CalculatorTests.cs'), 'utf8'));
  assert.deepEqual(r.tests.map(t => t.method), ['Adds', 'Fails', 'Skipped', 'AddsMany', 'ReadsEnvironment']);
  assert.ok(r.tests.every(t => t.className === 'Samples.NUnit.CalculatorTests'));
  assert.deepEqual(r.tests.find(t => t.method === 'Fails')!.categories, ['Slow']);
  assert.equal(r.tests.find(t => t.method === 'AddsMany')!.parameterized, true);
});

test('finds the MSTest sample tests, with data rows as parameterized', () => {
  const r = scanCSharp(fs.readFileSync(path.join(samples, 'MSTestTests/CalculatorTests.cs'), 'utf8'));
  assert.deepEqual(r.tests.map(t => t.method), ['Adds', 'Fails', 'Skipped', 'AddsMany', 'ReadsEnvironment']);
  assert.equal(r.tests.find(t => t.method === 'AddsMany')!.parameterized, true);
  assert.deepEqual(r.tests.find(t => t.method === 'Fails')!.categories, ['Slow']);
});

test('ignores tests inside comments, strings and method bodies', () => {
  const src = `
namespace A;
public class C
{
    // [Fact] public void InComment() {}
    /* [Fact]
       public void InBlockComment() {} */
    private const string S = "[Fact] public void InString() {}";
    private const string V = @"multi
      [Fact] public void InVerbatim() {}";
    private const string R = """
      [Fact] public void InRaw() {}
      """;
    [Fact]
    public void Real()
    {
        var x = "}";
        void Local() { }
        Action a = () => { };
    }
    [Fact] public void AfterBody() => Assert.True(true);
}`;
  assert.deepEqual(names(src), ['A.C.Real', 'A.C.AfterBody']);
});

test('handles generics, async, attributes with arguments, class categories and nested namespaces', () => {
  const src = `
using X;
namespace Outer
{
    namespace Inner
    {
        [TestFixture, Category("Db")]
        public class Repo<T> where T : class, new()
        {
            [Test, Category("Slow")]
            public async Task<int> LoadsAsync() { return await Task.FromResult(1); }

            [TestCase("a", new[] { 1, 2 })]
            [TestCase("b)", new int[0])]
            public void Many(string s, int[] values) { }

            [Test]
            public void Generic<TItem>() where TItem : struct { }

            public int Property { get; set; } = 3;
            [Obsolete] public void NotATest() { }
        }
    }
    public record Data(int X);
    public static class Empty { }
}`;
  const r = scanCSharp(src);
  assert.deepEqual(r.tests.map(t => `${t.className}.${t.method}`), ['Outer.Inner.Repo.LoadsAsync', 'Outer.Inner.Repo.Many', 'Outer.Inner.Repo.Generic']);
  assert.deepEqual(r.tests[0].categories, ['Db', 'Slow']);
  assert.deepEqual(r.tests[1].categories, ['Db']);
  assert.equal(r.tests[1].parameterized, true);
  assert.deepEqual(r.classes.map(c => c.className), ['Outer.Inner.Repo', 'Outer.Data', 'Outer.Empty']);
});

test('reads xUnit traits and MSTest categories on the class, and fully qualified attributes', () => {
  const src = `
namespace N {
  [Trait("Category", "Fast")]
  [Trait("Owner", "Ann")]
  public class T {
    [Xunit.FactAttribute] public void A() {}
    [global::Xunit.Theory, InlineData(1)] public void B(int x) {}
  }
  [TestClass, TestCategory("Ui")]
  public class M {
    [TestMethod, TestCategory(Categories.Smoke)] public void C() {}
    [DataTestMethod] [DataRow(1)] public void D(int x) {}
  }
}`;
  const r = scanCSharp(src);
  assert.deepEqual(r.tests.map(t => [t.method, t.categories, t.parameterized]), [
    ['A', ['Fast', 'Owner: Ann'], false],
    ['B', ['Fast', 'Owner: Ann'], true],
    ['C', ['Ui', 'Categories.Smoke'], false],
    ['D', ['Ui'], true],
  ]);
});

test('marks abstract classes and finds tests in the global namespace', () => {
  const src = `
public abstract class Base { [Fact] public void Shared() {} }
public sealed class Derived : Base { [Fact] public void Own() {} }`;
  const r = scanCSharp(src);
  assert.deepEqual(r.classes.map(c => [c.className, c.abstract]), [['Base', true], ['Derived', false]]);
  assert.deepEqual(r.tests.map(t => `${t.className}.${t.method}`), ['Base.Shared', 'Derived.Own']);
});

test('tokenizer keeps line numbers across multi-line strings and comments', () => {
  const tokens = tokenize('a /* x\ny */ "s\\"t"\n@"v\n\nw" b');
  assert.deepEqual(tokens.map(t => [t.value ?? t.text, t.line]), [['a', 0], ['s"t', 1], ['v\n\nw', 2], ['b', 4]]);
  assert.deepEqual(tokenize('{ "}" }').map(t => t.text), ['{', '""', '}']);
});

test('interpolated strings with braces and quotes do not end early', () => {
  const src = `
namespace N;
public class T {
    [Fact] public void A() { var s = $"{(x ? "}" : "{")}"; }
    [Fact] public void B() { }
}`;
  assert.deepEqual(names(src), ['N.T.A', 'N.T.B']);
});
