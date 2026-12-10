/**
 * Reads Gherkin `.feature` files (English keywords) and works out the test classes and methods
 * that Reqnroll and SpecFlow generate from them, so scenarios can be listed and matched to results
 * without a build.
 */

export interface ExampleRow {
  values: string[];
  /** Zero-based line of the table row. */
  line: number;
  tags: string[];
  /** Reqnroll's pickle index: the position of this row among all runnable scenarios in the feature. */
  pickle: number;
}

export interface Scenario {
  title: string;
  /** Zero-based line of the `Scenario:` keyword. */
  line: number;
  column: number;
  /** Tags of the feature, rule and scenario, without the `@`. */
  tags: string[];
  outline: boolean;
  /** Column names of the examples, for outlines. */
  header: string[];
  examples: ExampleRow[];
  /** Pickle index of a plain scenario. */
  pickle: number;
  rule?: string;
}

export interface Feature {
  title: string;
  line: number;
  column: number;
  tags: string[];
  scenarios: Scenario[];
  /** Set when the file declares a language other than English, which this reader cannot parse. */
  language?: string;
}

const keyword = (line: string, words: string[]) => {
  for (const w of words) if (line.startsWith(w + ':')) return line.slice(w.length + 1).trim();
  return undefined;
};

const featureWords = ['Feature', 'Business Need', 'Ability'];
const ruleWords = ['Rule'];
const backgroundWords = ['Background'];
const outlineWords = ['Scenario Outline', 'Scenario Template'];
const scenarioWords = ['Scenario', 'Example'];
const examplesWords = ['Examples', 'Scenarios'];

/** Cells of a `| a | b |` row, with `\|`, `\\` and `\n` escapes. */
export function tableCells(row: string): string[] {
  const s = row.trim();
  const cells: string[] = [];
  let cur = '';
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      const n = s[++i];
      cur += n === 'n' ? '\n' : n;
    } else if (c === '|') {
      cells.push(cur.replace(/^[ \t]+|[ \t]+$/g, ''));
      cur = '';
    } else cur += c;
  }
  return cells;
}

function tagsOf(line: string): string[] {
  const noComment = line.replace(/\s#.*$/, '');
  return noComment.split(/\s+/).filter(t => t.startsWith('@') && t.length > 1).map(t => t.slice(1));
}

export function parseFeature(text: string): Feature | undefined {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let feature: Feature | undefined;
  let pendingTags: string[] = [];
  let ruleTags: string[] = [];
  let rule: string | undefined;
  let current: Scenario | undefined;
  let examplesTags: string[] | undefined;
  let headerPending = false;
  let docString: string | undefined;
  let pickle = 0;
  let language: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (docString) { if (line.startsWith(docString)) docString = undefined; continue; }
    if (line.startsWith('"""') || line.startsWith('```')) { docString = line.slice(0, 3); continue; }
    if (!line) continue;
    if (line.startsWith('#')) {
      const lang = /^#\s*language\s*:\s*(\S+)/i.exec(line)?.[1];
      if (lang && !feature) language = lang;
      continue;
    }
    if (line.startsWith('@')) { pendingTags.push(...tagsOf(line)); continue; }
    const column = raw.length - raw.trimStart().length;
    let v: string | undefined;
    if ((v = keyword(line, featureWords)) !== undefined) {
      feature = { title: v, line: i, column, tags: pendingTags, scenarios: [] };
      pendingTags = [];
      continue;
    }
    if (!feature) continue;
    if ((v = keyword(line, ruleWords)) !== undefined) {
      rule = v; ruleTags = pendingTags; pendingTags = []; current = undefined; examplesTags = undefined;
      continue;
    }
    if (keyword(line, backgroundWords) !== undefined) { current = undefined; examplesTags = undefined; pendingTags = []; continue; }
    const outlineTitle = keyword(line, outlineWords);
    const scenarioTitle = outlineTitle === undefined ? keyword(line, scenarioWords) : undefined;
    if (outlineTitle !== undefined || scenarioTitle !== undefined) {
      current = {
        title: (outlineTitle ?? scenarioTitle)!, line: i, column, tags: [...new Set([...feature.tags, ...ruleTags, ...pendingTags])],
        outline: outlineTitle !== undefined, header: [], examples: [], pickle: -1, rule,
      };
      pendingTags = [];
      examplesTags = undefined;
      feature.scenarios.push(current);
      continue;
    }
    if ((v = keyword(line, examplesWords)) !== undefined) {
      if (current) {
        // Reqnroll treats any scenario with examples as an outline.
        current.outline = true;
        examplesTags = pendingTags;
        headerPending = true;
      }
      pendingTags = [];
      continue;
    }
    if (line.startsWith('|') && current && examplesTags) {
      const cells = tableCells(line);
      if (headerPending) { if (!current.header.length) current.header = cells; headerPending = false; }
      else current.examples.push({ values: cells, line: i, tags: examplesTags, pickle: -1 });
      continue;
    }
    // Steps, step tables and descriptions are not needed.
  }
  if (!feature) return undefined;
  for (const s of feature.scenarios) {
    if (s.outline) for (const e of s.examples) e.pickle = pickle++;
    else s.pickle = pickle++;
  }
  if (language && language.toLowerCase() !== 'en') feature.language = language;
  return feature;
}

/**
 * Reqnroll's identifier rules: `.`, `-` and line breaks become `_`, accents are dropped,
 * each word (also after `_`) starts with a capital, other characters are removed, and a leading digit gets `_`.
 */
export function toIdentifier(text: string): string {
  let s = text.replace(/[\n.\-]+/g, '_');
  s = s.normalize('NFD').replace(/\p{Mn}/gu, '');
  s = s.replace(/(^|[^\p{L}\p{Nd}])(\p{Ll})/gu, (_, pre: string, c: string) => pre + c.toUpperCase());
  s = s.replace(/[^\p{L}\p{Nd}_]/gu, '');
  if (/^\p{Nd}/u.test(s)) s = '_' + s;
  return s;
}

export const featureClassName = (title: string) => toIdentifier(title) + 'Feature';

/** The namespace of a feature's generated class: the project's root namespace plus its folders. */
export function featureNamespace(rootNamespace: string, folders: readonly string[]): string {
  return [rootNamespace, ...folders.map(toIdentifier)].filter(Boolean).join('.');
}

/** The default root namespace for a project, as the .NET SDK sets it. */
export function defaultRootNamespace(projectName: string): string {
  return projectName.replace(/ /g, '_');
}

/** Values in the trailing `(...)` of a result name, without names, quotes or brackets. */
export function trailingArguments(name: string): string[] | undefined {
  const s = name.trimEnd();
  if (!s.endsWith(')')) return undefined;
  // Find the matching `(` from the end, skipping quoted text.
  let depth = 0;
  let quote: string | undefined;
  let start = -1;
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i];
    if (quote) { if (c === quote && s[i - 1] !== '\\') quote = undefined; continue; }
    if (c === '"' || c === '\'') { quote = c; continue; }
    if (c === ')' || c === ']') depth++;
    else if (c === '(' || c === '[') { depth--; if (depth === 0) { start = i; break; } }
  }
  if (start < 0) return undefined;
  const body = s.slice(start + 1, -1);
  const args: string[] = [];
  let cur = '';
  depth = 0;
  quote = undefined;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { cur += c; if (c === quote && body[i - 1] !== '\\') quote = undefined; continue; }
    if (c === '"' || c === '\'') { quote = c; cur += c; continue; }
    if (c === '[' || c === '(' || c === '{') depth++;
    if (c === ']' || c === ')' || c === '}') depth--;
    if (c === ',' && depth === 0) { args.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() || args.length) args.push(cur);
  return args.map(a => {
    let v = a.trim().replace(/^[A-Za-z_@][\w]*:\s+/, '');
    if (/^".*"$/s.test(v)) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    return v;
  });
}

/** The example row a result name stands for: matched by Reqnroll's pickle index, or else by its values. */
export function exampleFor(name: string, scenario: Pick<Scenario, 'header' | 'examples'>): ExampleRow | undefined {
  const args = trailingArguments(name);
  if (!args) return undefined;
  const n = scenario.header.length;
  const pickle = args.length > n && /^\d+$/.test(args[n]) ? Number(args[n]) : undefined;
  if (pickle !== undefined) {
    const byPickle = scenario.examples.find(e => e.pickle === pickle);
    if (byPickle) return byPickle;
  }
  const values = args.slice(0, n);
  const matches = scenario.examples.filter(e => e.values.length === values.length && e.values.every((v, i) => v === values[i]));
  return matches[0];
}

/** A short label for an example row: `a: 1, b: 2, sum: 3`. */
export function exampleLabel(header: readonly string[], row: ExampleRow): string {
  return row.values.map((v, i) => `${header[i] ?? i + 1}: ${v}`).join(', ');
}

export interface FeatureTest {
  namespace: string;
  classPath: string[];
  className: string;
  method: string;
  line: number;
  column: number;
  categories: string[];
  parameterized: boolean;
  /** The scenario title, shown instead of the method name. */
  title: string;
  bdd: { header: string[]; examples: ExampleRow[] };
}

/**
 * The tests Reqnroll generates for a feature file: one class per feature in a namespace made from the
 * project's root namespace and the file's folders, one method per scenario.
 * `relativeDir` is the feature file's folder relative to the project, split into parts.
 */
export function featureTests(feature: Feature, rootNamespace: string, relativeDir: readonly string[]): { className: string; namespace: string; title: string; line: number; column: number; tests: FeatureTest[] } {
  const namespace = featureNamespace(rootNamespace, relativeDir);
  const cls = featureClassName(feature.title);
  const className = `${namespace}.${cls}`;
  const tests = feature.scenarios.map(s => ({
    namespace, classPath: [cls], className, method: toIdentifier(s.title), line: s.line, column: s.column,
    categories: s.tags.filter(t => t.toLowerCase() !== 'ignore'), parameterized: s.outline,
    title: s.title, bdd: { header: s.header, examples: s.examples },
  }));
  return { className, namespace, title: feature.title, line: feature.line, column: feature.column, tests };
}

/** A result name that exampleFor maps back to the row, for tools that do not name rows themselves. */
export function exampleResultName(title: string, row: ExampleRow): string {
  return `${title}(${[...row.values.map(v => JSON.stringify(v)), row.pickle].join(',')})`;
}
