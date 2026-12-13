/** Finds XCTest and Swift Testing tests in Swift source without compiling it. */

export interface SwiftTest {
  /** Types from outermost to innermost; empty for a free @Test function. */
  types: string[];
  /** What the test is called in filters and results: `testAdds`, or `addsMany(a:b:sum:)`. */
  name: string;
  /** From `@Test("…")`. */
  title?: string;
  /** Zero-based. */
  line: number;
  column: number;
  tags: string[];
  parameterized: boolean;
  framework: 'xctest' | 'swift-testing';
}

export interface SwiftType { types: string[]; title?: string; line: number; column: number }

export interface SwiftScan {
  tests: SwiftTest[];
  types: SwiftType[];
  /** Every class and what it inherits from first, to follow XCTestCase subclasses across files. */
  classes: Map<string, string>;
  /** Test methods of classes not yet known to be XCTestCases: they count once a superclass is. */
  candidates: { owner: string; test: SwiftTest }[];
}

interface Token { kind: 'id' | 'string' | 'punct'; text: string; value: string; line: number; column: number }

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 0;
  let lineStart = 0;
  const n = text.length;
  const newline = (at: number) => { line++; lineStart = at + 1; };
  while (i < n) {
    const c = text[i];
    if (c === '\n') { newline(i); i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (text.startsWith('//', i)) { while (i < n && text[i] !== '\n') i++; continue; }
    if (text.startsWith('/*', i)) { // nested in Swift
      let depth = 0;
      while (i < n) {
        if (text.startsWith('/*', i)) { depth++; i += 2; } else if (text.startsWith('*/', i)) { i += 2; if (--depth === 0) break; } else { if (text[i] === '\n') newline(i); i++; }
      }
      continue;
    }
    const at = { line, column: i - lineStart };
    const raw = /^#+"/.exec(text.slice(i, i + 8));
    if (c === '"' || raw) {
      const hashes = raw ? raw[0].length - 1 : 0;
      i += hashes;
      const quote = text.startsWith('"""', i) ? '"""' : '"';
      const close = quote + '#'.repeat(hashes);
      i += quote.length;
      let value = '';
      while (i < n && !text.startsWith(close, i)) {
        if (text[i] === '\n') { if (quote.length === 1) break; newline(i); }
        const escape = '\\' + '#'.repeat(hashes);
        if (text.startsWith(escape, i)) {
          i += escape.length;
          if (text[i] === '(') { // interpolation, which may hold strings itself
            let depth = 0;
            const from = i;
            do {
              if (text[i] === '(') depth++; else if (text[i] === ')') depth--; else if (text[i] === '"') { i++; while (i < n && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1; } else if (text[i] === '\n') newline(i);
              i++;
            } while (i < n && depth > 0);
            value += '\\' + text.slice(from, i);
          } else { value += { n: '\n', t: '\t', '0': '\0' }[text[i]] ?? text[i] ?? ''; i++; }
          continue;
        }
        value += text[i++];
      }
      i += close.length;
      // A multi-line string starts after its first line break and ends before the closing line.
      if (quote.length === 3) value = value.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
      tokens.push({ kind: 'string', text: '""', value, ...at });
      continue;
    }
    if (/[\p{L}_$`]/u.test(c)) {
      let j = i + 1;
      if (c === '`') { j = text.indexOf('`', i + 1) + 1 || n; } else while (j < n && /[\p{L}\p{N}_$]/u.test(text[j])) j++;
      const word = text.slice(i, j).replace(/`/g, '');
      tokens.push({ kind: 'id', text: word, value: word, ...at });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) { while (i < n && /[0-9A-Za-z_.]/.test(text[i]) && !(text[i] === '.' && text[i + 1] === '.')) i++; continue; }
    if (text.startsWith('->', i)) { tokens.push({ kind: 'punct', text: '->', value: '->', ...at }); i += 2; continue; }
    tokens.push({ kind: 'punct', text: c, value: c, ...at });
    i++;
  }
  return tokens;
}

const typeWords = new Set(['class', 'struct', 'enum', 'actor', 'extension', 'protocol']);

/** `addsMany(a:b:sum:)` from a function's name and its parameter tokens. */
function signature(name: string, params: Token[]): string {
  const labels: string[] = [];
  let depth = 0;
  let current: Token[] = [];
  const flush = () => {
    const colon = current.findIndex(t => t.text === ':');
    const before = (colon < 0 ? [] : current.slice(0, colon)).filter(t => t.kind === 'id' && !['inout', 'borrowing', 'consuming', 'isolated', 'sending'].includes(t.text));
    if (before.length) labels.push(before[0].text);
    current = [];
  };
  for (const t of params) {
    if ('([<{'.includes(t.text) && t.kind === 'punct') depth++;
    if (')]>}'.includes(t.text) && t.kind === 'punct') depth--;
    if (t.text === ',' && depth === 0) { flush(); continue; }
    if (t.text === '@' && depth === 0) continue;
    current.push(t);
  }
  if (current.length) flush();
  return `${name}(${labels.map(l => `${l}:`).join('')})`;
}

export function scanSwift(source: string): SwiftScan {
  const tokens = tokenize(source);
  const out: SwiftScan = { tests: [], types: [], classes: new Map(), candidates: [] };
  const is = (i: number, text: string) => tokens[i]?.kind === 'punct' && tokens[i].text === text;
  const word = (i: number, text?: string) => tokens[i]?.kind === 'id' && (text === undefined || tokens[i].text === text);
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

  interface Attribute { name: string; args: Token[] }
  const strings = (a: Attribute | undefined) => a?.args.filter(t => t.kind === 'string').map(t => t.value) ?? [];
  /** `.tags(.slow, .fast)` in a @Test or @Suite. */
  const tagsOf = (attributes: Attribute[]) => attributes.flatMap(a => {
    const out: string[] = [];
    for (let k = 0; k < a.args.length; k++) {
      if (a.args[k].text !== 'tags' || a.args[k + 1]?.text !== '(') continue;
      for (let m = k + 2; m < a.args.length && a.args[m].text !== ')'; m++) if (a.args[m].kind === 'id' && a.args[m - 1]?.text === '.') out.push(a.args[m].text);
    }
    return out;
  });

  /** Reads declarations in a body; `owner` is the type it belongs to, or none at the top level. */
  const body = (from: number, to: number, owner: { types: string[]; xctest: boolean | 'maybe'; tags: string[]; name: string } | undefined) => {
    let attributes: Attribute[] = [];
    let modifiers = new Set<string>();
    const reset = () => { attributes = []; modifiers = new Set(); };
    for (let i = from; i < to; i++) {
      const t = tokens[i];
      if (is(i, '@') && word(i + 1)) {
        let j = i + 1;
        while (is(j + 1, '.') && word(j + 2)) j += 2;
        const end = is(j + 1, '(') ? after(j + 1) : j + 1;
        attributes.push({ name: tokens[j].text, args: tokens.slice(j + 2, end - 1) });
        i = end - 1;
        continue;
      }
      if (t.kind === 'id' && typeWords.has(t.text) && word(i + 1) && !is(i - 1, '.')) {
        let j = i + 1;
        let name = tokens[j].text;
        while (is(j + 1, '.') && word(j + 2)) { j += 2; name += '.' + tokens[j].text; } // extension A.B
        j++;
        if (is(j, '<')) j = after(j);
        const supers: string[] = [];
        if (is(j, ':')) for (j++; j < to && !is(j, '{') && !word(j, 'where'); j++) if (word(j) && (is(j - 1, ':') || is(j - 1, ','))) supers.push(tokens[j].text);
        while (j < to && !is(j, '{')) j++;
        const end = after(j);
        const types = t.text === 'extension' ? name.split('.') : [...(owner?.types ?? []), name];
        const full = types.join('.');
        const suite = attributes.find(a => a.name === 'Suite');
        if (t.text === 'class' && supers.length) out.classes.set(full, supers[0]);
        const xctest = t.text === 'protocol' ? false : supers.includes('XCTestCase') || (t.text === 'class' || t.text === 'extension' ? 'maybe' as const : false);
        if (t.text !== 'extension' && t.text !== 'protocol') out.types.push({ types, title: strings(suite)[0], line: tokens[i + 1].line, column: tokens[i + 1].column });
        body(j + 1, end - 1, { types, xctest, tags: [...(t.text === 'extension' ? [] : owner?.tags ?? []), ...tagsOf(suite ? [suite] : [])], name: full });
        i = end - 1;
        reset();
        continue;
      }
      if (word(i, 'func') && word(i + 1)) {
        const nameTok = tokens[i + 1];
        let j = i + 2;
        if (is(j, '<')) j = after(j);
        if (!is(j, '(')) { i = j; reset(); continue; }
        const params = tokens.slice(j + 1, after(j) - 1);
        j = after(j);
        while (j < to && !is(j, '{') && !is(j, '}') && !(word(j) && (j > i + 2) && ['func', 'var', 'let', 'init'].includes(tokens[j].text))) j++;
        const test = attributes.find(a => a.name === 'Test');
        const isStatic = modifiers.has('static') || modifiers.has('class');
        if (test && !isStatic) {
          const title = strings(test)[0];
          out.tests.push({
            types: owner?.types ?? [], name: signature(nameTok.text, params), ...(title !== undefined && /^\s*"/.test('"') && test.args[0]?.kind === 'string' ? { title } : {}),
            line: nameTok.line, column: nameTok.column, tags: [...new Set([...(owner?.tags ?? []), ...tagsOf([test])])],
            parameterized: test.args.some(a => a.text === 'arguments'), framework: 'swift-testing',
          });
        } else if (owner && owner.xctest && /^test/.test(nameTok.text) && params.length === 0 && !isStatic && !modifiers.has('private')) {
          const found: SwiftTest = { types: owner.types, name: nameTok.text, line: nameTok.line, column: nameTok.column, tags: [], parameterized: false, framework: 'xctest' };
          if (owner.xctest === true) out.tests.push(found); else out.candidates.push({ owner: owner.name, test: found });
        }
        if (is(j, '{')) i = after(j) - 1; else i = j - 1;
        reset();
        continue;
      }
      if (is(i, '{')) { i = after(i) - 1; reset(); continue; }
      if (is(i, '(') || is(i, '[')) { i = after(i) - 1; continue; }
      if (is(i, ';') || is(i, '}')) { reset(); continue; }
      if (t.kind === 'id') modifiers.add(t.text);
    }
  };
  body(0, tokens.length, undefined);
  return out;
}

/** Keeps the XCTest methods of classes that turn out to inherit from XCTestCase, through classes in any file of the target. */
export function settleXCTest(scans: readonly SwiftScan[]): SwiftTest[][] {
  const classes = new Map(scans.flatMap(s => [...s.classes]));
  const isTestCase = (name: string, seen = new Set<string>()): boolean => {
    const base = classes.get(name) ?? classes.get(name.split('.').pop()!);
    if (!base || seen.has(name)) return false;
    seen.add(name);
    return base === 'XCTestCase' || isTestCase(base, seen);
  };
  return scans.map(s => s.candidates.filter(c => isTestCase(c.owner)).map(c => c.test));
}
