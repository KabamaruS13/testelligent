/** Reads Go test files: test functions, testify suites and godog runners, without a build. Plain TypeScript. */

export interface GoFunc {
  name: string;
  /** Set by the caller, which knows the file. */
  file?: string;
  /** Zero-based. */
  line: number;
  column: number;
  /** Calls `Run(` in its body, so it may report subtests. */
  subtests: boolean;
}

export interface GoTest extends GoFunc { kind: 'test' | 'example' | 'fuzz' }

export interface GoMethod extends GoFunc { receiver: string }

export interface GoScan {
  tests: GoTest[];
  /** Methods named `Test…` without parameters: testify runs them for suite types. */
  methods: GoMethod[];
  /** Struct types and the types they embed, such as `suite.Suite`. */
  structs: { name: string; embeds: string[]; line: number; column: number; file?: string }[];
  /** Test functions that run a testify suite of a type. */
  runners: { test: string; type: string }[];
  /** Test functions that run godog scenarios as subtests, and the feature paths they name. */
  godog: { test: string; paths: string[]; tags?: string }[];
}

/** The source with comments and the insides of strings blanked, keeping every offset and line break. */
export function blank(src: string): string {
  const out: string[] = [];
  const n = src.length;
  const fill = (from: number, to: number) => out.push(src.slice(from, to).replace(/[^\n]/g, ' '));
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { let j = src.indexOf('\n', i); if (j < 0) j = n; fill(i, j); i = j; continue; }
    if (c === '/' && src[i + 1] === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; fill(i, j); i = j; continue; }
    if (c === '`') { let j = src.indexOf('`', i + 1); j = j < 0 ? n : j + 1; out.push('`'); fill(i + 1, Math.max(i + 1, j - 1)); if (j - 1 > i) out.push('`'); i = j; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      j = Math.min(j + 1, n);
      out.push(c); fill(i + 1, Math.max(i + 1, j - 1)); if (j - 1 > i) out.push(src[j - 1] === c ? c : ' ');
      i = j;
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join('');
}

/** Offset of the bracket that closes the one at `open`, in blanked code. */
function closing(code: string, open: number): number {
  const pair: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (pair[ch]) stack.push(pair[ch]);
    else if (ch === ')' || ch === '}' || ch === ']') { stack.pop(); if (!stack.length) return i; }
  }
  return code.length - 1;
}

function position(code: string, offset: number): { line: number; column: number } {
  const before = code.slice(0, offset);
  const line = (before.match(/\n/g) ?? []).length;
  return { line, column: offset - (before.lastIndexOf('\n') + 1) };
}

/** Go's rule for test names: `Test` alone, or followed by something that is not a lower-case letter. */
const named = (name: string, prefix: string) => name.startsWith(prefix) && (name.length === prefix.length || !/\p{Ll}/u.test(name[prefix.length]));

/** The body of a function whose parameters end at `paramsEnd`, skipping result types such as `interface{}`. Go puts its brace on the same line. */
function bodyAfter(code: string, paramsEnd: number): [number, number] | undefined {
  for (let i = paramsEnd + 1; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\n') return undefined; // a declaration without a body
    if (ch === '(' || ch === '[') { i = closing(code, i); continue; }
    if (ch === '{') {
      if (/\b(interface|struct)\s*$/.test(code.slice(paramsEnd + 1, i))) { i = closing(code, i); continue; }
      return [i, closing(code, i)];
    }
  }
  return undefined;
}

export function scanGo(source: string): GoScan {
  const code = blank(source);
  const out: GoScan = { tests: [], methods: [], structs: [], runners: [], godog: [] };

  // gofmt starts top-level declarations at the start of a line.
  for (const m of code.matchAll(/^func[ \t]*(\([^)]*\))?[ \t]*([\p{L}_][\p{L}\p{N}_]*)[ \t]*(\[[^\]]*\])?[ \t]*\(/gmu)) {
    const [, receiver, name] = m;
    const open = m.index + m[0].length - 1;
    const close = closing(code, open);
    const params = code.slice(open + 1, close).trim();
    const body = bodyAfter(code, close);
    if (!body) continue;
    const text = code.slice(body[0], body[1] + 1);
    const at = position(code, m.index + m[0].indexOf(name, receiver?.length ?? 0));
    const f = { name, ...at, subtests: /\.Run\s*\(/.test(text) };
    if (receiver) {
      const type = /\*?\s*([\p{L}_][\p{L}\p{N}_]*)\s*(\[[^\]]*\])?\s*$/u.exec(receiver.slice(1, -1))?.[1];
      if (type && named(name, 'Test') && !params) out.methods.push({ ...f, receiver: type });
      continue;
    }
    if (m[3]) continue; // generic functions are not tests
    if (named(name, 'Test') && name !== 'TestMain' && /^\w+\s+\*\s*\w+\.T$/.test(params)) {
      out.tests.push({ ...f, kind: 'test' });
      for (const r of text.matchAll(/\bsuite\.Run\s*\(\s*\w+\s*,\s*(?:new\s*\(\s*([\p{L}_][\p{L}\p{N}_]*)\s*\)|&\s*([\p{L}_][\p{L}\p{N}_]*)\s*\{|(\w+)\s*\))/gu)) {
        const type = r[1] ?? r[2] ?? new RegExp(`\\b${r[3]}\\s*:?=\\s*(?:new\\s*\\(\\s*(\\w+)|&\\s*(\\w+)\\s*\\{)`).exec(text)?.slice(1).find(Boolean);
        if (type) out.runners.push({ test: name, type });
      }
      if (/\bgodog\.TestSuite\b/.test(text) && /\bTestingT\s*:/.test(text)) {
        const original = source.slice(body[0], body[1] + 1);
        const list = /\bPaths\s*:\s*\[\]string\s*\{([^}]*)\}/.exec(original)?.[1];
        const paths = list ? [...list.matchAll(/"((?:[^"\\]|\\.)*)"|`([^`]*)`/g)].map(p => p[2] ?? JSON.parse(`"${p[1]}"`) as string) : [];
        const tags = /\bTags\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(original)?.[1];
        out.godog.push({ test: name, paths: paths.length ? paths : ['features'], ...(tags ? { tags } : {}) });
      }
    } else if (named(name, 'Fuzz') && /^\w+\s+\*\s*\w+\.F$/.test(params)) {
      out.tests.push({ ...f, kind: 'fuzz', subtests: true });
    } else if (named(name, 'Example') && !params && /^[ \t]*\/\/[ \t]*(unordered )?output:/im.test(source.slice(body[0], body[1] + 1))) {
      // Examples run only with an output comment, and their names may go on after an underscore: Example_suffix, ExampleT_Method.
      out.tests.push({ ...f, kind: 'example', subtests: false });
    }
  }

  const struct = (name: string, open: number, start: number) => {
    const fields = code.slice(open + 1, closing(code, open));
    const embeds = fields.split(/[\n;]/).map(l => /^\s*\*?\s*([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?)\s*(?:\[[^\]]*\])?\s*(?:`\s*`)?\s*$/u.exec(l)?.[1]).filter((e): e is string => !!e);
    out.structs.push({ name, embeds, ...position(code, start) });
  };
  for (const m of code.matchAll(/^type[ \t]+([\p{L}_][\p{L}\p{N}_]*)[ \t]*(?:\[[^\]]*\])?[ \t]+struct[ \t]*\{/gmu)) struct(m[1], m.index + m[0].length - 1, m.index + m[0].indexOf(m[1], 4));
  for (const g of code.matchAll(/^type[ \t]*\(/gm)) {
    const open = g.index + g[0].length - 1;
    const end = closing(code, open);
    const inner = code.slice(open + 1, end);
    for (const m of inner.matchAll(/^[ \t]*([\p{L}_][\p{L}\p{N}_]*)[ \t]*(?:\[[^\]]*\])?[ \t]+struct[ \t]*\{/gmu)) {
      const at = open + 1 + m.index;
      struct(m[1], at + m[0].length - 1, at + m[0].indexOf(m[1]));
    }
  }
  return out;
}

export interface SuiteTests {
  /** The suite type, the test that runs it and its test methods, own and embedded. */
  suites: { type: string; runner: string; file?: string; line: number; column: number; methods: GoMethod[] }[];
  /** Tests that only run suites or godog: their results are those of the suite methods or scenarios. */
  runnerTests: Set<string>;
}

/** Puts a package's files together: which types are testify suites, and the methods each suite runs. */
export function settleSuites(scans: readonly GoScan[]): SuiteTests {
  const structs = new Map(scans.flatMap(s => s.structs).map(s => [s.name, s]));
  const methods = scans.flatMap(s => s.methods);
  const isSuite = (type: string, seen = new Set<string>()): boolean => {
    if (seen.has(type)) return false;
    seen.add(type);
    return (structs.get(type)?.embeds ?? []).some(e => /^\w+\.Suite$/.test(e) || isSuite(e, seen));
  };
  const methodsOf = (type: string, seen = new Set<string>()): GoMethod[] => {
    if (seen.has(type)) return [];
    seen.add(type);
    const own = methods.filter(m => m.receiver === type);
    const inherited = (structs.get(type)?.embeds ?? []).flatMap(e => methodsOf(e, seen)).filter(m => !own.some(o => o.name === m.name));
    return [...own, ...inherited];
  };
  const suites: SuiteTests['suites'] = [];
  const runnerTests = new Set<string>();
  for (const s of scans) {
    for (const r of s.runners) {
      if (!isSuite(r.type) || suites.some(x => x.type === r.type)) continue;
      const def = structs.get(r.type)!;
      suites.push({ type: r.type, runner: r.test, file: def.file, line: def.line, column: def.column, methods: methodsOf(r.type).sort((a, b) => (a.name < b.name ? -1 : 1)) }); // testify runs them in name order
      runnerTests.add(r.test);
    }
    for (const g of s.godog) runnerTests.add(g.test);
  }
  return { suites, runnerTests };
}
