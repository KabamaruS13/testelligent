import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { exampleFor, exampleLabel, featureClassName, featureNamespace, parseFeature, tableCells, toIdentifier, trailingArguments } from '../../src/bdd/gherkin';

const samples = path.resolve(__dirname, '../../../test/fixtures/Samples');

test('reads the sample feature: background, tags, outlines, named examples and pickle indexes', () => {
  const f = parseFeature(fs.readFileSync(path.join(samples, 'ReqnrollXUnit/Features/Calculator.feature'), 'utf8'))!;
  assert.equal(f.title, 'Calculator');
  assert.deepEqual(f.tags, ['calculator']);
  assert.deepEqual(f.scenarios.map(s => [s.title, s.line, s.outline, s.pickle]), [
    ['Add two numbers', 7, false, 0],
    ['Adding goes wrong', 14, false, 1],
    ['Not ready yet', 21, false, 2],
    ['Add <a> and <b>', 24, true, -1],
    ['Reads the environment', 40, false, 6],
  ]);
  assert.deepEqual(f.scenarios[1].tags, ['calculator', 'slow']);
  const outline = f.scenarios[3];
  assert.deepEqual(outline.header, ['a', 'b', 'sum']);
  assert.deepEqual(outline.examples.map(e => [e.values.join(' '), e.line, e.pickle, e.tags.join()]), [
    ['1 2 3', 32, 3, ''], ['2 2 5', 33, 4, ''], ['-1 -2 -3', 38, 5, 'edge'],
  ]);
});

test('reads rules, Example as a scenario keyword, and skips doc strings and comments', () => {
  const f = parseFeature(`# a comment
@one @two # trailing comment
Feature: F
  Description text that mentions Scenario: not a scenario

  Rule: R
    Example: First
      Given a doc string
        """
        Scenario: inside a doc string
        """
    @three
    Scenario Template: Second <x>
      Examples:
        | x |
        | 1 |
  Rule: Other
    Scenario: Third
`)!;
  assert.deepEqual(f.tags, ['one', 'two']);
  assert.deepEqual(f.scenarios.map(s => [s.title, s.rule, s.tags.join(), s.outline]), [
    ['First', 'R', 'one,two', false], ['Second <x>', 'R', 'one,two,three', true], ['Third', 'Other', 'one,two', false],
  ]);
  assert.deepEqual(f.scenarios.map(s => s.pickle), [0, -1, 2]);
  assert.equal(parseFeature('# language: de\nFunktionalität: X'), undefined);
  assert.equal(parseFeature('# language: fr\nFeature: X')!.language, 'fr');
});

test('table cells and escapes', () => {
  assert.deepEqual(tableCells('| a | b\\|c | d\\\\e | \\n |'), ['a', 'b|c', 'd\\e', '\n']);
  assert.deepEqual(tableCells('|  |x|'), ['', 'x']);
});

test('turns titles into Reqnroll identifiers', () => {
  assert.equal(toIdentifier('Add two numbers'), 'AddTwoNumbers');
  assert.equal(toIdentifier('Add <a> and <b>'), 'AddAAndB');
  assert.equal(toIdentifier('2.5 rounds to 2'), '_2_5RoundsTo2');
  assert.equal(toIdentifier('Handles well-known edge-cases... and, commas!'), 'HandlesWell_KnownEdge_Cases_AndCommas');
  assert.equal(toIdentifier('Ünïcode café   with  spaces_and_snake_case'), 'UnicodeCafeWithSpaces_And_Snake_Case');
  assert.equal(featureClassName('Rounding & "precision" (v2)'), 'RoundingPrecisionV2Feature');
  assert.equal(featureNamespace('ReqnrollXUnit', ['Features', 'Math']), 'ReqnrollXUnit.Features.Math');
  assert.equal(featureNamespace('Root', []), 'Root');
});

test('finds the example row for each adapter\'s result name', () => {
  const f = parseFeature(fs.readFileSync(path.join(samples, 'ReqnrollXUnit/Features/Calculator.feature'), 'utf8'))!;
  const outline = f.scenarios[3];
  const row = (name: string) => exampleFor(name, outline)?.line;
  assert.equal(row('Add <a> and <b>(a: "2", b: "2", sum: "5", __pickleIndex: "4", exampleTags: [])'), 33);
  assert.equal(row('Add <a> and <b>(a: "-1", b: "-2", sum: "-3", __pickleIndex: "5", exampleTags: ["edge"])'), 38);
  assert.equal(row('AddAAndB("1","2","3","3",null)'), 32);
  assert.equal(row('Add <a> and <b>(-1,-2,-3,5)'), 38);
  assert.equal(row('Add <a> and <b>(1,2,3)'), 32, 'by values when there is no pickle index');
  assert.equal(row('Add <a> and <b>'), undefined);
  assert.equal(exampleLabel(outline.header, outline.examples[2]), 'a: -1, b: -2, sum: -3');
  assert.deepEqual(trailingArguments('T (v2)(x: "a, (b)", y: [1, 2])'), ['a, (b)', '[1, 2]']);
});
