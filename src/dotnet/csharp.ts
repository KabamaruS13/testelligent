/**
 * A small C# reader that finds test methods in source text without compiling it.
 * It understands namespaces (block and file-scoped), nested classes, attributes,
 * generic methods and expression bodies, and skips comments, strings and method bodies.
 */

export type Framework = 'xunit' | 'nunit' | 'mstest';

export interface SourceTest {
  /** Namespace, '' for the global namespace. */
  namespace: string;
  /** Class names from outermost to innermost. */
  classPath: string[];
  /** Fully qualified class name as test adapters report it: `Ns.Outer+Inner`. */
  className: string;
  method: string;
  /** Zero-based line and column of the method name. */
  line: number;
  column: number;
  categories: string[];
  /** True for theories, test cases and data rows: one method, many results. */
  parameterized: boolean;
}

export interface SourceClass {
  namespace: string;
  classPath: string[];
  className: string;
  line: number;
  column: number;
  abstract: boolean;
}

export interface ScanResult {
  tests: SourceTest[];
  classes: SourceClass[];
}

interface Token {
  kind: 'id' | 'punct' | 'string' | 'number';
  /** For strings always `""`, so string contents never look like code; the contents are in `value`. */
  text: string;
  value?: string;
  line: number;
  column: number;
}

/** Splits C# source into tokens, dropping comments, preprocessor lines and whitespace. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 0;
  let lineStart = 0;
  const n = text.length;
  let atLineStart = true;
  const push = (kind: Token['kind'], value: string, startLine: number, startCol: number) => {
    tokens.push(kind === 'string' ? { kind, text: '""', value, line: startLine, column: startCol } : { kind, text: value, line: startLine, column: startCol });
  };
  while (i < n) {
    const c = text[i];
    if (c === '\n') { i++; line++; lineStart = i; atLineStart = true; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿') { i++; continue; }
    if (atLineStart && c === '#') { // preprocessor directive: skip the line
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    atLineStart = false;
    const col = i - lineStart;
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { if (text[i] === '\n') { line++; lineStart = i + 1; } i++; }
      i += 2;
      continue;
    }
    // Strings: regular, verbatim (@""), interpolated ($"", $@"", @$""), raw ("""...""").
    if (c === '"' || ((c === '@' || c === '$') && /^[@$]{1,4}"/.test(text.slice(i, i + 5)))) {
      const startLine = line;
      let j = i;
      let verbatim = false;
      let dollars = 0;
      while (text[j] === '@' || text[j] === '$') { if (text[j] === '@') verbatim = true; else dollars++; j++; }
      let quotes = 0;
      while (text[j + quotes] === '"') quotes++;
      let value = '';
      if (quotes >= 3) { // raw string literal
        j += quotes;
        const close = '"'.repeat(quotes);
        const end = text.indexOf(close, j);
        const stop = end < 0 ? n : end;
        value = text.slice(j, stop);
        for (let k = j; k < stop; k++) if (text[k] === '\n') { line++; lineStart = k + 1; }
        i = stop + quotes;
      } else {
        j++; // opening quote
        let depth = 0;
        while (j < n) {
          const d = text[j];
          if (d === '\n') { line++; lineStart = j + 1; }
          if (verbatim && d === '"' && text[j + 1] === '"' && depth === 0) { value += '"'; j += 2; continue; }
          if (!verbatim && d === '\\' && depth === 0) { value += unescape(text[j + 1]); j += 2; continue; }
          if (dollars && d === '{') { if (text[j + 1] === '{' && depth === 0) { value += '{'; j += 2; continue; } depth++; }
          else if (dollars && d === '}' && depth > 0) depth--;
          else if (d === '"' && depth === 0) { j++; break; }
          else if (!verbatim && d === '\n' && depth === 0) break; // unterminated
          if (depth === 0) value += d;
          j++;
        }
        i = j;
      }
      push('string', value, startLine, col);
      continue;
    }
    if (c === '\'') { // character literal
      let j = i + 1;
      while (j < n && text[j] !== '\'' && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
      push('string', '', line, col);
      continue;
    }
    if (/[A-Za-z_@\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_\u0080-￿]/.test(text[j])) j++;
      let word = text.slice(i, j);
      if (word.startsWith('@')) word = word.slice(1);
      push('id', word, line, col);
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(text[j])) j++;
      push('number', text.slice(i, j), line, col);
      i = j;
      continue;
    }
    if (c === '=' && text[i + 1] === '>') { push('punct', '=>', line, col); i += 2; continue; }
    if (c === ':' && text[i + 1] === ':') { push('punct', '::', line, col); i += 2; continue; }
    push('punct', c, line, col);
    i++;
  }
  return tokens;
}

function unescape(c: string | undefined): string {
  switch (c) {
    case 'n': return '\n';
    case 't': return '\t';
    case 'r': return '\r';
    case '0': return '\0';
    default: return c ?? '';
  }
}

interface Attribute { name: string; args: Token[][] }

const typeKeywords = new Set(['class', 'struct', 'record', 'interface']);

/** The attribute name without namespace or `Attribute` suffix. */
function baseName(name: string): string {
  const last = name.split('.').pop()!;
  return last.endsWith('Attribute') && last !== 'Attribute' ? last.slice(0, -'Attribute'.length) : last;
}

const parameterizedAttributes = new Set(['Theory', 'TestCase', 'TestCaseSource', 'DataRow', 'DynamicData', 'InlineData', 'MemberData', 'ClassData', 'DataTestMethod', 'Combinatorial', 'Pairwise', 'Sequential', 'Values', 'ValueSource']);

/** Which test framework, if any, the attribute marks a test method for. */
export function testAttributeKind(name: string): { framework: Framework; parameterized: boolean } | undefined {
  const b = baseName(name);
  if (b === 'Fact' || b.endsWith('Fact')) return { framework: 'xunit', parameterized: false };
  if (b === 'Theory' || b.endsWith('Theory')) return { framework: 'xunit', parameterized: true };
  if (b === 'Test') return { framework: 'nunit', parameterized: false };
  if (b === 'TestCase' || b === 'TestCaseSource') return { framework: 'nunit', parameterized: true };
  if (b === 'TestMethod' || b.endsWith('TestMethod')) return { framework: 'mstest', parameterized: b === 'DataTestMethod' };
  return undefined;
}

function stringArg(arg: Token[] | undefined): string | undefined {
  if (!arg) return undefined;
  const s = arg.find(t => t.kind === 'string');
  if (s) return s.value;
  if (arg.length && arg.every(t => t.kind === 'id' || t.text === '.')) return arg.map(t => t.text).join(''); // a constant
  return undefined;
}

/** Categories that an attribute gives: NUnit [Category], MSTest [TestCategory], xUnit [Trait]. */
function categoriesOf(attr: Attribute): string[] {
  const b = baseName(attr.name);
  if (b === 'Category' || b === 'TestCategory') {
    const v = stringArg(attr.args[0]);
    return v ? [v] : [];
  }
  if (b === 'Trait') {
    const key = stringArg(attr.args[0]);
    const value = stringArg(attr.args[1]);
    if (!key || value === undefined) return [];
    return [key.toLowerCase() === 'category' ? value : `${key}: ${value}`];
  }
  return [];
}

interface Scope {
  kind: 'namespace' | 'class' | 'block';
  name?: string;
  categories?: string[];
  /** Class scopes: the declared generic arity, for adapters that use `Name`1`. */
}

/** Finds test methods and the classes that hold them. */
export function scanCSharp(text: string): ScanResult {
  const tokens = tokenize(text);
  const tests: SourceTest[] = [];
  const classes: SourceClass[] = [];
  const stack: Scope[] = [];
  let fileNamespace = '';
  let pendingAttributes: Attribute[] = [];
  /** A declaration waiting for its `{`. */
  let pending: Scope | undefined;
  let i = 0;

  const namespaceName = () => {
    const parts = [fileNamespace, ...stack.filter(s => s.kind === 'namespace').map(s => s.name!)].filter(Boolean);
    return parts.join('.');
  };
  const classPath = () => stack.filter(s => s.kind === 'class').map(s => s.name!);
  const inBlock = () => stack.some(s => s.kind === 'block');
  const top = () => stack[stack.length - 1];

  /** Reads `[A, B(x)]` starting at tokens[i] === '['; returns the index after `]`. */
  const readAttributes = (start: number): number => {
    let j = start + 1;
    // Optional target such as `assembly:` or `return:`.
    if (tokens[j]?.kind === 'id' && tokens[j + 1]?.text === ':' ) j += 2;
    while (j < tokens.length && tokens[j].text !== ']') {
      let name = '';
      while (j < tokens.length && (tokens[j].kind === 'id' || tokens[j].text === '.' || tokens[j].text === '::')) { name += tokens[j].text === '::' ? '.' : tokens[j].text; j++; }
      const args: Token[][] = [];
      if (tokens[j]?.text === '(') {
        let depth = 0;
        let current: Token[] = [];
        for (; j < tokens.length; j++) {
          const t = tokens[j];
          if (t.text === '(' || t.text === '[' || t.text === '{') { depth++; if (depth === 1) continue; }
          if (t.text === ')' || t.text === ']' || t.text === '}') { depth--; if (depth === 0) { args.push(current); j++; break; } }
          if (t.text === ',' && depth === 1) { args.push(current); current = []; continue; }
          current.push(t);
        }
        if (args.length === 1 && args[0].length === 0) args.length = 0;
      }
      if (name) pendingAttributes.push({ name, args });
      if (tokens[j]?.text === ',') j++;
      else if (tokens[j]?.text !== ']') {
        // Something unexpected: skip to the closing bracket.
        let depth = 0;
        while (j < tokens.length && !(tokens[j].text === ']' && depth === 0)) { if (tokens[j].text === '[') depth++; if (tokens[j].text === ']') depth--; j++; }
      }
    }
    return j + 1;
  };

  /** Skips a balanced group starting at an opening bracket; returns the index after it. */
  const skipGroup = (start: number): number => {
    const open = tokens[start].text;
    const close = open === '(' ? ')' : open === '[' ? ']' : open === '<' ? '>' : '}';
    let depth = 0;
    for (let j = start; j < tokens.length; j++) {
      if (tokens[j].text === open) depth++;
      else if (tokens[j].text === close) { depth--; if (depth === 0) return j + 1; }
    }
    return tokens.length;
  };

  while (i < tokens.length) {
    const t = tokens[i];

    if (t.text === '{') {
      stack.push(pending ?? { kind: 'block' });
      pending = undefined;
      pendingAttributes = [];
      i++;
      continue;
    }
    if (t.text === '}') { stack.pop(); pendingAttributes = []; pending = undefined; i++; continue; }
    if (inBlock()) { i++; continue; }

    if (t.text === ';') { pendingAttributes = []; pending = undefined; i++; continue; }

    if (t.text === '[') { i = readAttributes(i); continue; }

    if (t.kind === 'id' && t.text === 'namespace') {
      let j = i + 1;
      let name = '';
      while (j < tokens.length && (tokens[j].kind === 'id' || tokens[j].text === '.')) { name += tokens[j].text; j++; }
      if (tokens[j]?.text === ';') { fileNamespace = name; i = j + 1; }
      else { pending = { kind: 'namespace', name }; i = j; }
      pendingAttributes = [];
      continue;
    }

    if (t.kind === 'id' && typeKeywords.has(t.text)) {
      const prev = tokens[i - 1];
      // `where T : class`, `record class`, `record struct` – only the type keyword before a name counts.
      if (prev && (prev.text === ':' || prev.text === ',' ) ) { i++; continue; }
      let j = i + 1;
      if (t.text === 'record' && (tokens[j]?.text === 'class' || tokens[j]?.text === 'struct')) j++;
      const nameTok = tokens[j];
      if (nameTok?.kind !== 'id') { i++; continue; }
      // Modifiers before the keyword, back to the previous statement boundary.
      let k = i - 1;
      let isAbstract = false;
      while (k >= 0 && tokens[k].kind === 'id') { if (tokens[k].text === 'abstract') isAbstract = true; k--; }
      const categories = pendingAttributes.flatMap(categoriesOf);
      const scope: Scope = { kind: t.text === 'interface' ? 'block' : 'class', name: nameTok.text, categories };
      if (scope.kind === 'class') {
        const path = [...classPath(), nameTok.text];
        const ns = namespaceName();
        classes.push({ namespace: ns, classPath: path, className: (ns ? ns + '.' : '') + path.join('+'), line: nameTok.line, column: nameTok.column, abstract: isAbstract });
      }
      // Skip generics, primary constructor and base list up to `{` or `;`.
      j++;
      while (j < tokens.length && tokens[j].text !== '{' && tokens[j].text !== ';') {
        if (tokens[j].text === '(' || tokens[j].text === '[') j = skipGroup(j); else j++;
      }
      pending = scope;
      pendingAttributes = [];
      i = j;
      continue;
    }

    // A member inside a class: look for `name(` or `name<...>(` before any `{`, `;`, `=` or `=>`.
    if (top()?.kind === 'class' && (t.kind === 'id')) {
      let j = i;
      let nameTok: Token | undefined;
      while (j < tokens.length) {
        const u = tokens[j];
        if (u.text === '(') {
          // Method name is the identifier before `(`, or before a generic argument list.
          let k = j - 1;
          if (tokens[k]?.text === '>') {
            let depth = 0;
            for (; k >= i; k--) { if (tokens[k].text === '>') depth++; else if (tokens[k].text === '<') { depth--; if (depth === 0) break; } }
            k--;
          }
          if (tokens[k]?.kind === 'id' && k > i - 1 && tokens[k].text !== 'operator' && tokens[k - 1]?.text !== 'operator') nameTok = tokens[k];
          break;
        }
        if (u.text === '{' || u.text === ';' || u.text === '=' || u.text === '=>' || u.text === '[' || u.text === '}') break;
        if (u.kind === 'id' && typeKeywords.has(u.text) && j > i) break;
        j++;
      }
      if (nameTok && tokens[j]?.text === '(') {
        const kinds = pendingAttributes.map(a => testAttributeKind(a.name)).filter(Boolean) as { framework: Framework; parameterized: boolean }[];
        const isClassName = nameTok.text === classPath().at(-1);
        if (kinds.length && !isClassName) {
          const parameterized = kinds.some(k => k.parameterized) || pendingAttributes.some(a => parameterizedAttributes.has(baseName(a.name)));
          const path = classPath();
          const ns = namespaceName();
          const classCategories = stack.filter(s => s.kind === 'class').flatMap(s => s.categories ?? []);
          const categories = [...new Set([...classCategories, ...pendingAttributes.flatMap(categoriesOf)])];
          tests.push({
            namespace: ns, classPath: path, className: (ns ? ns + '.' : '') + path.join('+'), method: nameTok.text,
            line: nameTok.line, column: nameTok.column, categories, parameterized,
          });
        }
        pendingAttributes = [];
        // Skip the parameter list, then the body: `{ ... }`, `=> ...;` or `;`.
        j = skipGroup(j);
        while (j < tokens.length && tokens[j].text !== '{' && tokens[j].text !== ';' && tokens[j].text !== '=>') j++;
        if (tokens[j]?.text === '{') { pending = { kind: 'block' }; i = j; continue; }
        if (tokens[j]?.text === '=>') {
          let depth = 0;
          while (j < tokens.length) {
            const u = tokens[j].text;
            if (u === '(' || u === '{' || u === '[') depth++;
            else if (u === ')' || u === '}' || u === ']') depth--;
            else if (u === ';' && depth === 0) break;
            j++;
          }
        }
        i = j + 1;
        continue;
      }
      // Fields, properties and the like: skip to the end of the declaration.
      if (tokens[j]?.text === '{') { pending = { kind: 'block' }; pendingAttributes = []; i = j; continue; }
      if (tokens[j]?.text === '=' || tokens[j]?.text === '=>') {
        let depth = 0;
        while (j < tokens.length) {
          const u = tokens[j].text;
          if (u === '(' || u === '{' || u === '[') depth++;
          else if (u === ')' || u === '}' || u === ']') { if (depth === 0) break; depth--; }
          else if (u === ';' && depth === 0) break;
          j++;
        }
        pendingAttributes = [];
        i = tokens[j]?.text === ';' ? j + 1 : j;
        continue;
      }
      i = Math.max(j, i + 1);
      continue;
    }

    i++;
  }
  return { tests, classes };
}
