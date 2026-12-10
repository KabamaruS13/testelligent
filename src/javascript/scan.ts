/** Finds tests in JavaScript and TypeScript source without running it. */

import { parse, type ParserPlugin } from '@babel/parser';

export interface JsTest {
  /** Titles of the groups around the test, from outermost to innermost. */
  groups: string[];
  title: string;
  /** Zero-based. */
  line: number;
  column: number;
  tags: string[];
  /** The titles hold placeholders such as `%i`, `$name` or `${x}`, or the test runs once per row. */
  dynamic: boolean;
}

export interface JsGroup { groups: string[]; line: number; column: number }

export interface JsScan {
  tests: JsTest[];
  groups: JsGroup[];
  /** Names of imported and required modules. */
  imports: Set<string>;
}

type Kind = 'group' | 'test';
// Loosely typed on purpose: only a few node shapes matter, and all are checked before use.
type Node = { type: string; start: number; end: number; loc: { start: { line: number; column: number } }; [key: string]: any };

const known: Record<string, Kind> = {
  describe: 'group', context: 'group', suite: 'group', fdescribe: 'group', xdescribe: 'group', xcontext: 'group',
  it: 'test', test: 'test', specify: 'test', fit: 'test', xit: 'test', xtest: 'test', xspecify: 'test',
};
const modifiers = new Set(['only', 'skip', 'todo', 'concurrent', 'sequential', 'serial', 'parallel', 'shuffle', 'failing', 'fails', 'fixme', 'fail', 'slow', 'configure']);
/** Calls that return the function to call with the title: `test.each(rows)('title', fn)`. */
const factories = new Set(['each', 'for', 'skipIf', 'runIf']);

const functions = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);

interface Called { kind: Kind; perRow: boolean; modifiers: string[] }

/** Throws a SyntaxError for code too broken to read, such as a half-typed line. */
export function scanJavaScript(source: string, fileName: string): JsScan {
  const result: JsScan = { tests: [], groups: [], imports: new Set() };
  const typescript = /\.[cm]?tsx?$/.test(fileName);
  const plugins: ParserPlugin[] = [...(typescript ? ['typescript' as const] : ['flow' as const]), ...(/\.[cm]?ts$/.test(fileName) ? [] : ['jsx' as const]), 'decorators-legacy'];
  const root = parse(source, { sourceType: 'unambiguous', errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowUndeclaredExports: true, plugins }).program as unknown as Node;
  /** Names that stand for `test`, `describe` and so on in this file. */
  const names = new Map<string, Kind>(Object.entries(known));

  const called = (callee: Node): Called | undefined => {
    if (callee.type === 'Identifier') { const kind = names.get(callee.name); return kind && { kind, perRow: false, modifiers: [] }; }
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const on = called(callee.object);
      const name: string = callee.property.name;
      // Playwright and node:test hang groups and tests on `test`.
      if (callee.object.type === 'Identifier' && on?.kind === 'test' && (name === 'describe' || name === 'suite')) return { ...on, kind: 'group' };
      return on && modifiers.has(name) ? { ...on, modifiers: [...on.modifiers, name] } : undefined;
    }
    const inner: Node | undefined = callee.type === 'CallExpression' ? callee.callee : callee.type === 'TaggedTemplateExpression' ? callee.tag : undefined;
    if (inner?.type === 'MemberExpression' && !inner.computed && factories.has(inner.property.name)) {
      const on = called(inner.object);
      return on && { ...on, perRow: on.perRow || ['each', 'for'].includes(inner.property.name) };
    }
    return undefined;
  };

  /** The title an argument gives, with unknown parts written as `${code}`. */
  const titleOf = (n: Node | undefined): { text: string; dynamic: boolean } | undefined => {
    if (!n) return undefined;
    const hole = (x: Node) => { const code = source.slice(x.start, x.end).replace(/\s+/g, ' '); return '${' + (/[{}]/.test(code) || code.length > 40 ? '…' : code) + '}'; };
    switch (n.type) {
      case 'StringLiteral': return { text: n.value, dynamic: false };
      case 'NumericLiteral': return { text: String(n.value), dynamic: false };
      case 'TemplateLiteral': return { text: n.quasis.map((q: any, i: number) => (q.value.cooked ?? q.value.raw) + (i < n.expressions.length ? hole(n.expressions[i]) : '')).join(''), dynamic: n.expressions.length > 0 };
      case 'BinaryExpression': {
        if (n.operator !== '+') return undefined;
        const part = (x: Node) => titleOf(x) ?? { text: hole(x), dynamic: true };
        const a = part(n.left); const b = part(n.right);
        return { text: a.text + b.text, dynamic: a.dynamic || b.dynamic };
      }
      case 'TSAsExpression': case 'TSNonNullExpression': case 'TSSatisfiesExpression': case 'ParenthesizedExpression': return titleOf(n.expression);
      case 'ClassExpression': case 'FunctionExpression': return n.id ? { text: n.id.name, dynamic: false } : undefined;
      // `describe(Calculator, …)` takes the class's name, but a plain variable may hold any title.
      case 'Identifier': return /^[A-Z]/.test(n.name) && /[a-z]/.test(n.name) ? { text: n.name, dynamic: false } : { text: hole(n), dynamic: true };
      case 'MemberExpression': return !n.computed && n.property.name === 'name' && n.object.type === 'Identifier' && /^[A-Z]/.test(n.object.name) ? { text: n.object.name, dynamic: false } : { text: hole(n), dynamic: true };
      case 'CallExpression': return { text: hole(n), dynamic: true };
      default: return undefined;
    }
  };

  const tagsOf = (args: Node[]): string[] => {
    const details = args.find(a => a.type === 'ObjectExpression');
    const property = details?.properties.find((p: Node) => p.type === 'ObjectProperty' && ['tag', 'tags'].includes(p.key.name ?? p.key.value));
    const values: Node[] = property?.value.type === 'ArrayExpression' ? property.value.elements : property ? [property.value] : [];
    return values.filter(v => v?.type === 'StringLiteral').map(v => v.value.replace(/^@/, ''));
  };

  interface Place { groups: string[]; dynamic: boolean; tags: string[] }

  const visit = (n: any, place: Place, parent?: Node): void => {
    if (Array.isArray(n)) { for (const x of n) visit(x, place, parent); return; }
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'ImportDeclaration') {
      result.imports.add(n.source.value);
      for (const s of n.specifiers) if (s.type === 'ImportSpecifier') { const kind = known[s.imported.name ?? s.imported.value]; if (kind) names.set(s.local.name, kind); }
      return;
    }
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init?.type === 'CallExpression' && n.init.callee.type === 'MemberExpression' && n.init.callee.property.name === 'extend') {
      const base = called(n.init.callee.object);
      if (base) names.set(n.id.name, base.kind); // const check = test.extend({ … })
    }
    // Code in helper functions runs wherever they are called, so where its tests end up is only known after a run.
    if (functions.has(n.type) && parent && !['CallExpression', 'NewExpression', 'AwaitExpression'].includes(parent.type)) return;
    if (n.type === 'CallExpression') {
      if (n.callee.type === 'Identifier' && n.callee.name === 'require' && n.arguments[0]?.type === 'StringLiteral') result.imports.add(n.arguments[0].value);
      const c = called(n.callee);
      const args: Node[] = n.arguments;
      const body = args.slice(1).filter(a => functions.has(a.type)).pop();
      const title = c && titleOf(args[0]);
      // Without a body this is a pending test, or something else such as `test.skip(condition, 'reason')`.
      const pending = c?.kind === 'test' && args.length === 1 && args[0].type === 'StringLiteral' && c.modifiers.every(m => m === 'todo' || m === 'concurrent');
      const reference = args.length >= 2 && ['Identifier', 'CallExpression', 'MemberExpression'].includes(args[args.length - 1].type) && title && !title.dynamic && args[0].type !== 'Identifier' && !c?.modifiers.length;
      if (c && title && (body || pending || reference)) {
        const start = n.loc.start;
        const dynamic = place.dynamic || title.dynamic || c.perRow;
        const tags = [...place.tags, ...tagsOf(args), ...[...title.text.matchAll(/(?:^|\s)@([\w-]+)/g)].map(m => m[1])];
        if (c.kind === 'group') {
          const groups = [...place.groups, title.text];
          result.groups.push({ groups, line: start.line - 1, column: start.column });
          if (body) visit(body.body, { groups, dynamic, tags }, undefined);
        } else {
          result.tests.push({ groups: place.groups, title: title.text, line: start.line - 1, column: start.column, tags: [...new Set(tags)], dynamic });
        }
        return;
      }
    }
    for (const key of Object.keys(n)) {
      if (key === 'loc' || key === 'type' || key === 'extra' || key.endsWith('Comments')) continue;
      const v = n[key];
      if (v && typeof v === 'object') visit(v, place, n);
    }
  };
  visit(root.body, { groups: [], dynamic: false, tags: [] }, root);
  return result;
}

/** A pattern for the titles that a title with placeholders can turn into. */
export function titlePattern(title: string): string {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = '';
  let last = 0;
  for (const m of title.matchAll(/\$\{[^}]*\}|%%|%[a-zA-Z#$]|\$#|\$[A-Za-z_][\w.]*/g)) {
    out += escape(title.slice(last, m.index)) + (m[0] === '%%' ? '%' : '[\\s\\S]*');
    last = m.index + m[0].length;
  }
  return out + escape(title.slice(last));
}
