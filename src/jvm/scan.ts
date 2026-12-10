/** Finds tests in Java and Kotlin source without compiling it: JUnit, TestNG and Kotest. */

export interface JvmTest {
  classPath: string[];
  /** The method, or the test's title in Kotest. */
  name: string;
  /** From @DisplayName. */
  title?: string;
  /** Zero-based. */
  line: number;
  column: number;
  tags: string[];
  parameterized: boolean;
  /** TestNG's `enabled = false`, which it does not report. */
  disabled?: boolean;
}

export interface JvmClass {
  classPath: string[];
  title?: string;
  line: number;
  column: number;
  abstract: boolean;
  /** Runs Cucumber features: through a JUnit Platform suite, or in another way. */
  cucumber?: 'suite' | 'runner';
  kotest?: boolean;
}

export interface JvmScan { package: string; tests: JvmTest[]; classes: JvmClass[] }

interface Token {
  kind: 'id' | 'string' | 'punct';
  /** For strings always `""`, so that contents never look like code. */
  text: string;
  value: string;
  /** A Kotlin string with `$name` or `${code}` in it. */
  dynamic?: boolean;
  line: number;
  column: number;
}

/** Splits source into names, strings and punctuation; drops comments, numbers and whitespace. */
export function tokenize(text: string, kotlin: boolean): Token[] {
  const tokens: Token[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 0;
  let lineStart = i;
  const n = text.length;
  const newline = () => { line++; lineStart = i + 1; };
  while (i < n) {
    const c = text[i];
    if (c === '\n') { newline(); i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') {
      let depth = 0;
      while (i < n) {
        if (text.startsWith('/*', i) && (depth === 0 || kotlin)) { depth++; i += 2; } // Kotlin's comments nest
        else if (text.startsWith('*/', i)) { i += 2; if (--depth === 0) break; }
        else { if (text[i] === '\n') newline(); i++; }
      }
      continue;
    }
    const at = { line, column: i - lineStart };
    if (c === '"') {
      const quote = text.startsWith('"""', i) ? '"""' : '"';
      i += quote.length;
      let value = '';
      let dynamic = false;
      while (i < n && !text.startsWith(quote, i)) {
        if (text[i] === '\n') { if (quote.length === 1) break; newline(); }
        if (text[i] === '\\' && (quote.length === 1 || !kotlin)) { const e = text[i + 1]; value += { n: '\n', t: '\t', r: '\r' }[e] ?? e ?? ''; i += 2; continue; }
        if (kotlin && text[i] === '$' && /[A-Za-z_{]/.test(text[i + 1] ?? '')) {
          dynamic = true;
          if (text[i + 1] !== '{') { value += text[i++]; continue; }
          let depth = 0;
          const from = i;
          i++;
          do { // code inside a string, which may hold strings itself
            if (text[i] === '{') depth++;
            else if (text[i] === '}') depth--;
            else if (text[i] === '\n') newline();
            else if (text[i] === '"') { i++; while (i < n && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1; }
            i++;
          } while (i < n && depth > 0);
          const code = text.slice(from + 2, i - 1).trim();
          value += /[{}]/.test(code) || code.length > 40 ? '${…}' : '${' + code + '}';
          continue;
        }
        value += text[i++];
      }
      if (text.startsWith(quote, i)) i += quote.length;
      if (quote.length === 3 && !kotlin) value = value.replace(/^[ \t]*\n/, '').trim();
      tokens.push({ kind: 'string', text: '""', value, dynamic, ...at });
      continue;
    }
    if (c === '\'') { i++; while (i < n && text[i] !== '\'' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1; i++; continue; }
    if (c === '`' && kotlin) {
      const end = text.indexOf('`', i + 1);
      const stop = end < 0 ? n : end;
      const name = text.slice(i + 1, stop);
      tokens.push({ kind: 'id', text: name, value: name, ...at });
      i = stop + 1;
      continue;
    }
    if (/[\p{L}_$]/u.test(c)) {
      let j = i + 1;
      while (j < n && /[\p{L}\p{N}_$]/u.test(text[j])) j++;
      const name = text.slice(i, j);
      tokens.push({ kind: 'id', text: name, value: name, ...at });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) { while (i < n && /[0-9A-Za-z_]/.test(text[i])) i++; continue; }
    const two = text.slice(i, i + 2);
    if (two === '::' || two === '->') { tokens.push({ kind: 'punct', text: two, value: two, ...at }); i += 2; continue; }
    tokens.push({ kind: 'punct', text: c, value: c, ...at });
    i++;
  }
  return tokens;
}

interface Annotation { name: string; args: Token[] }

const testAnnotations: Record<string, boolean> = { Test: false, ParameterizedTest: true, RepeatedTest: true, TestFactory: true, TestTemplate: true };
const specStyles = new Set(['FunSpec', 'StringSpec', 'ShouldSpec', 'DescribeSpec', 'BehaviorSpec', 'FreeSpec', 'WordSpec', 'FeatureSpec', 'ExpectSpec']);
const blocks = new Set(['context', 'describe', 'given', 'when', 'and', 'feature']);
const leaves = new Set(['test', 'it', 'should', 'then', 'scenario', 'expect']);

/** `xtest`, `fit` and `Given` are `test`, `it` and `given` in another mood. */
function dslWord(word: string): 'block' | 'leaf' | undefined {
  for (const w of [word, word.replace(/^[xf](?=[a-z])/, ''), word[0].toLowerCase() + word.slice(1)]) {
    if (blocks.has(w)) return 'block';
    if (leaves.has(w)) return 'leaf';
  }
  return undefined;
}

export function scanJvm(source: string, kotlin: boolean): JvmScan {
  const tokens = tokenize(source, kotlin);
  const result: JvmScan = { package: '', tests: [], classes: [] };
  const is = (i: number, text: string) => tokens[i]?.kind === 'punct' && tokens[i].text === text;
  const word = (i: number, text?: string) => tokens[i]?.kind === 'id' && (text === undefined || tokens[i].text === text);
  const testng = /\borg\.testng\b/.test(source);

  /** The index after a balanced group that starts at `i`. */
  const after = (i: number): number => {
    const close: Record<string, string> = { '(': ')', '{': '}', '[': ']', '<': '>' };
    const open = tokens[i].text;
    let depth = 0;
    for (let j = i; j < tokens.length; j++) {
      if (tokens[j].kind !== 'punct') continue;
      if (tokens[j].text === open) depth++;
      else if (tokens[j].text === close[open] && --depth === 0) return j + 1;
    }
    return tokens.length;
  };

  const strings = (args: Token[]) => args.filter(t => t.kind === 'string').map(t => t.value);
  const tagsOf = (annotations: Annotation[]) => annotations.flatMap(a => {
    if (a.name === 'Tag' || a.name === 'Tags') return strings(a.args);
    if (a.name === 'Category' || a.name === 'Categories') return a.args.filter((t, i) => t.kind === 'id' && t.text !== 'class' && a.args[i - 1]?.text !== '.').map(t => t.text);
    if (a.name !== 'Test') return [];
    const at = a.args.findIndex(t => t.text === 'groups'); // TestNG: groups = {"a", "b"}
    if (at < 0) return [];
    const out: string[] = [];
    for (let j = at + 2; j < a.args.length && !(a.args[j].kind === 'id' && a.args[j + 1]?.text === '='); j++) if (a.args[j].kind === 'string') out.push(a.args[j].value);
    return out;
  });
  const titleOf = (annotations: Annotation[]) => { const a = annotations.find(x => x.name === 'DisplayName'); return a && strings(a.args).join('') || undefined; };

  /** Kotest: the tests inside a spec's lambda or init block, from just after its `{`. */
  const dsl = (from: number, to: number, path: string[], tags: string[]): void => {
    for (let i = from; i < to; i++) {
      const t = tokens[i];
      const add = (kind: 'block' | 'leaf', title: string, dynamic: boolean, body: number) => {
        const end = after(body);
        if (kind === 'block') {
          result.classes.push({ classPath: [...path, title], line: t.line, column: t.column, abstract: false, kotest: true });
          dsl(body + 1, end - 1, [...path, title], tags);
        } else result.tests.push({ classPath: path, name: title, line: t.line, column: t.column, tags, parameterized: dynamic || path.some(p => /\$[A-Za-z_{]/.test(p)) });
        i = end - 1;
      };
      /** Skips `.config(…)`; returns the index of the `{` that should follow. */
      const bodyAt = (j: number) => { if (is(j, '.') && word(j + 1, 'config') && is(j + 2, '(')) j = after(j + 2); return is(j, '{') ? j : -1; };
      if (t.kind === 'id' && is(i + 1, '(') && tokens[i + 2]?.kind === 'string' && !is(i - 1, '.')) {
        const kind = dslWord(t.text);
        const body = kind ? bodyAt(after(i + 1)) : -1;
        if (kind && body >= 0) add(kind, tokens[i + 2].value, !!tokens[i + 2].dynamic, body);
      } else if (t.kind === 'string' && !is(i - 1, '(') && !is(i - 1, ',')) {
        const body = bodyAt(i + 1);
        if (body >= 0) add('leaf', t.value, !!t.dynamic, body); // StringSpec, and inside FreeSpec and WordSpec
        else if (is(i + 1, '-') && is(i + 2, '{')) add('block', t.value, !!t.dynamic, i + 2); // FreeSpec
        else if (word(i + 1) && /^(should|when)$/i.test(tokens[i + 1].text) && is(i + 2, '{')) add('block', `${t.value} ${tokens[i + 1].text.toLowerCase()}`, !!t.dynamic, i + 2); // WordSpec
      } else if (is(i, '{')) {
        // Loops and helper blocks are looked through; functions are not.
        if (kotlin && is(i - 1, ')')) { let j = i - 1; let depth = 0; for (; j > from; j--) { if (is(j, ')')) depth++; if (is(j, '(') && --depth === 0) break; } if (word(j - 2, 'fun')) i = after(i) - 1; }
      }
    }
  };

  interface Owner { path: string[]; tags: string[]; skip: boolean; testng: boolean; junit3: boolean }

  /** Reads declarations between two indexes: a file's top level or a class body. */
  const declarations = (from: number, to: number, owner: Owner | undefined): void => {
    let annotations: Annotation[] = [];
    let modifiers = new Set<string>();
    const reset = () => { annotations = []; modifiers = new Set(); };
    for (let i = from; i < to; i++) {
      const t = tokens[i];
      if (is(i, '@') && word(i + 1) && !word(i + 1, 'interface')) {
        let j = i + 1;
        if (kotlin && is(j + 1, ':') && word(j + 2)) j += 2; // @file:Suppress, @get:Rule
        while (is(j + 1, '.') && word(j + 2)) j += 2;
        const name = tokens[j].text;
        const end = is(j + 1, '(') ? after(j + 1) : j + 1;
        annotations.push({ name, args: tokens.slice(j + 1, end) });
        i = end - 1;
        continue;
      }
      if (word(i, 'package') && !owner) {
        let j = i + 1;
        while (word(j) && (j === i + 1 || is(j - 1, '.'))) { result.package += (result.package ? '.' : '') + tokens[j].text; j += is(j + 1, '.') ? 2 : 1; }
        i = j - 1;
        reset();
        continue;
      }
      const declares = t.kind === 'id' && (['class', 'interface', 'enum', 'record'].includes(t.text) || (kotlin && t.text === 'object')) && !is(i - 1, '.') && !is(i - 1, '::');
      if (declares && word(i + 1) && !(t.text === 'record' && !word(i + 1))) {
        if (word(i + 1, 'class')) continue; // `enum class`
        const name = tokens[i + 1];
        let j = i + 2;
        if (is(j, '<')) j = after(j);
        // The header up to the body: constructor, supertypes, and for Kotest the lambda passed to one.
        const header: Token[] = [];
        let spec: { from: number; to: number } | undefined;
        let style: string | undefined;
        let superTypes = !kotlin;
        while (j < to && !is(j, '{') && !is(j, ';')) {
          if (kotlin && (word(j) && ['class', 'fun', 'val', 'var', 'object', 'interface', 'private', 'internal', 'data', 'abstract', 'open', 'enum', 'sealed'].includes(tokens[j].text) || is(j, '@') || is(j, '}'))) break; // a class without a body
          if (is(j, ':')) superTypes = true;
          if (superTypes && word(j) && specStyles.has(tokens[j].text)) style = tokens[j].text;
          if (is(j, '(')) {
            const end = after(j);
            if (style && is(j + 1, '{')) spec = { from: j + 2, to: end - 2 };
            header.push(...tokens.slice(j, end));
            j = end;
            continue;
          }
          header.push(tokens[j]);
          j++;
        }
        const path = [...(owner?.path ?? []), name.text];
        const named = (a: string) => annotations.find(x => x.name === a);
        const has = (a: string, value: RegExp) => !!named(a)?.args.some(x => value.test(x.kind === 'string' ? x.value : x.text));
        const cucumber = has('IncludeEngines', /^cucumber$/) ? 'suite' as const
          : has('RunWith', /Cucumber/) || has('CucumberOptions', /./) || header.some(x => /^AbstractTestNGCucumberTests$/.test(x.text)) || !!named('Cucumber') ? 'runner' as const : undefined;
        const abstract = modifiers.has('abstract') || modifiers.has('sealed') || t.text === 'interface' || (!!owner && owner.skip);
        const tags = [...(owner?.tags ?? []), ...tagsOf(annotations)];
        result.classes.push({ classPath: path, title: titleOf(annotations), line: name.line, column: name.column, abstract, ...(cucumber ? { cucumber } : {}), ...(style ? { kotest: true } : {}) });
        if (spec && !abstract) dsl(spec.from, spec.to, path, tags);
        if (is(j, '{')) {
          const end = after(j);
          if (style && !abstract) { for (let k = j + 1; k < end; k++) if (word(k, 'init') && is(k + 1, '{')) dsl(k + 2, after(k + 1) - 1, path, tags); }
          else declarations(j + 1, end - 1, { path, tags, skip: abstract, testng: testng && !!named('Test'), junit3: header.some(x => x.text === 'TestCase') });
          i = end - 1;
        } else i = j - 1;
        reset();
        continue;
      }
      if (t.kind === 'id' && is(i + 1, '(') && owner && (!kotlin || word(i - 1, 'fun') || is(i - 1, '>'))) {
        const kind = annotations.map(a => testAnnotations[a.name]).filter(x => x !== undefined);
        const implied = (owner.testng && modifiers.has('public') && modifiers.has('void') && !annotations.some(a => /^(Before|After|DataProvider|Factory)/.test(a.name)))
          || (owner.junit3 && t.text.startsWith('test') && modifiers.has('void'));
        if ((kind.length || implied) && !owner.skip && !modifiers.has('abstract')) {
          const data = annotations.some(a => a.name === 'Test' && a.args.some(x => x.text === 'dataProvider' || x.text === 'invocationCount'));
          const off = annotations.some(a => a.name === 'Test' && a.args.some((x, n) => x.text === 'enabled' && a.args[n + 2]?.text === 'false'));
          result.tests.push({
            ...(off ? { disabled: true } : {}), classPath: owner.path, name: t.text, title: titleOf(annotations), line: t.line, column: t.column,
            tags: [...new Set([...owner.tags, ...tagsOf(annotations)])], parameterized: kind.includes(true) || data,
          });
        }
        i = after(i + 1) - 1;
        // The body follows, after `throws X` or `: Type`; an expression body (`= …`) is read past like any other code.
        let j = i + 1;
        while (j < to && !is(j, '{') && !is(j, ';') && !is(j, '=') && !is(j, '}') && !is(j, '@') && !(word(j) && ['fun', 'class', 'val', 'var'].includes(tokens[j].text))) j++;
        if (is(j, '{')) i = after(j) - 1;
        else if (is(j, ';')) i = j;
        reset();
        continue;
      }
      if (is(i, '{')) { i = after(i) - 1; reset(); continue; }
      if (is(i, '(') || is(i, '[')) { i = after(i) - 1; continue; }
      if (is(i, ';') || is(i, '}')) { reset(); continue; }
      if (t.kind === 'id') modifiers.add(t.text);
    }
  };
  declarations(0, tokens.length, undefined);
  return result;
}
