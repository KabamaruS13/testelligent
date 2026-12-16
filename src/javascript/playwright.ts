/** Playwright's configs: which files are one, and which tests each takes. Reads them without running them. */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse, type ParserPlugin } from '@babel/parser';
import { globToRegExp } from '../languages/globs';

/** `playwright.config.ts`, and named ones such as `playwright.integration.config.js`. `playwright-ct` is for component tests, which have a runner of their own. */
export const playwrightConfig = /^playwright(?!-ct\.)(?:[.\-_][\w.\-]+)?\.config(?:\.(?!(?:test|spec)\.)[\w\-]+)*\.[cm]?[jt]s$/;
const standard = /^playwright\.config\.[cm]?[jt]s$/;

type Node = { type: string; [key: string]: any };
/** Stands for anything that only running the config would tell. */
const unknown = Symbol('unknown');
type Value = unknown;
type Fields = Record<string, Value>;
const isFields = (v: Value): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof RegExp);

interface Module { exports: () => Value }

/** The last text of each config that could be read, for while one is half typed. */
const lastGood = new Map<string, Node>();

function program(file: string): Node | undefined {
  try {
    const plugins: ParserPlugin[] = /\.[cm]?ts$/.test(file) ? ['typescript'] : [];
    const root = parse(fs.readFileSync(file, 'utf8'), { sourceType: 'unambiguous', allowReturnOutsideFunction: true, plugins }).program as unknown as Node;
    lastGood.set(file, root);
    return root;
  } catch {
    return fs.existsSync(file) ? lastGood.get(file) : undefined;
  }
}

function resolveModule(from: string, name: string): string | undefined {
  if (!/^\.{1,2}(\/|$)/.test(name)) return undefined;
  const base = path.resolve(path.dirname(from), name);
  const endings = ['', '.ts', '.js', '.mjs', '.cjs', '.mts', '.cts', '/index.ts', '/index.js'];
  // TypeScript lets an import say `.js` for a `.ts` file.
  return [...endings.map(e => base + e), base.replace(/\.([cm]?)js$/, '.$1ts')].find(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
}

/** Later configs win; projects with the same name are put together, as Playwright's defineConfig does. */
function defineConfig(configs: Value[]): Value {
  const out: Fields = {};
  for (const c of configs.filter(isFields)) {
    const before = out.projects;
    Object.assign(out, c);
    if (!Array.isArray(before) || !Array.isArray(c.projects)) continue;
    const merged: Value[] = [...before];
    for (const p of c.projects) {
      const at = isFields(p) ? merged.findIndex(x => isFields(x) && x.name === p.name) : -1;
      if (at < 0) merged.push(p); else merged[at] = { ...merged[at] as Fields, ...p as Fields };
    }
    out.projects = merged;
  }
  return out;
}

function load(file: string, modules: Map<string, Module>): Module {
  const known = modules.get(file);
  if (known) return known;
  const names = new Map<string, () => Value>();
  const exported: Record<string, () => Value> = {};
  let main: Node | undefined;
  let exporting = false;
  const module: Module = {
    exports: () => {
      if (exporting) return unknown; // modules that import each other
      exporting = true;
      try { return main ? value(main) : Object.fromEntries(Object.entries(exported).map(([k, get]) => [k, get()])); } finally { exporting = false; }
    },
  };
  modules.set(file, module);
  const imported = (name: string): Value => {
    const target = resolveModule(file, name);
    return target ? load(target, modules).exports() : unknown;
  };
  const busy = new Set<string>();
  const byName = (name: string): Value => {
    if (name === '__dirname') return path.dirname(file);
    const get = names.get(name);
    if (!get || busy.has(name)) return unknown;
    busy.add(name);
    try { return get(); } finally { busy.delete(name); }
  };
  const field = (v: Value, key: string): Value => (isFields(v) && Object.hasOwn(v, key) ? v[key] : unknown);
  const keyOf = (n: Node): string | undefined => (n.computed ? undefined : n.key.type === 'Identifier' ? n.key.name : typeof n.key.value === 'string' ? n.key.value : undefined);

  const value = (n: Node | null | undefined): Value => {
    if (!n) return unknown;
    switch (n.type) {
      case 'StringLiteral': return n.value;
      case 'TemplateLiteral': {
        const parts = n.expressions.map(value);
        return parts.every((p: Value) => typeof p === 'string') ? n.quasis.map((q: Node, i: number) => q.value.cooked + (parts[i] ?? '')).join('') : unknown;
      }
      case 'RegExpLiteral': try { return new RegExp(n.pattern, n.flags); } catch { return unknown; }
      case 'BinaryExpression': { const [a, b] = [value(n.left), value(n.right)]; return n.operator === '+' && typeof a === 'string' && typeof b === 'string' ? a + b : unknown; }
      // `process.env.DIR || './tests'`: what it is when nothing else is set.
      case 'LogicalExpression': { const left = value(n.left); return n.operator === '&&' || left !== unknown ? (n.operator === '&&' ? unknown : left) : value(n.right); }
      case 'ArrayExpression': return n.elements.filter(Boolean).flatMap((e: Node): Value[] => {
        if (e.type !== 'SpreadElement') return [value(e)];
        const v = value(e.argument);
        return Array.isArray(v) ? v : [unknown];
      });
      case 'ObjectExpression': {
        const out: Fields = {};
        for (const p of n.properties as Node[]) {
          if (p.type === 'SpreadElement') { const v = value(p.argument); if (isFields(v)) Object.assign(out, v); continue; }
          const key = keyOf(p);
          if (key) out[key] = p.type === 'ObjectProperty' ? value(p.value) : unknown;
        }
        return out;
      }
      case 'Identifier': return byName(n.name);
      case 'MemberExpression': {
        if (n.object.type === 'MetaProperty' && n.property.name === 'dirname') return path.dirname(file);
        return n.computed ? unknown : field(value(n.object), n.property.name);
      }
      case 'TSAsExpression': case 'TSSatisfiesExpression': case 'TSNonNullExpression': case 'ParenthesizedExpression': return value(n.expression);
      case 'CallExpression': {
        const name: string = n.callee.type === 'Identifier' ? n.callee.name : n.callee.type === 'MemberExpression' ? n.callee.property.name : '';
        const args = n.arguments as Node[];
        if (name === 'require') return args[0]?.type === 'StringLiteral' ? imported(args[0].value) : unknown;
        if (name === 'defineConfig') return defineConfig(args.map(value));
        if (name === 'join' || name === 'resolve') {
          const parts = args.map(value);
          if (!parts.length || !parts.every((p): p is string => typeof p === 'string')) return unknown;
          return name === 'join' ? path.join(...parts) : path.isAbsolute(parts[0]) ? path.resolve(...parts) : unknown;
        }
        return unknown;
      }
      default: return unknown;
    }
  };

  const declare = (n: Node) => {
    for (const d of n.declarations as Node[]) {
      if (d.id.type === 'Identifier') names.set(d.id.name, () => value(d.init));
      else if (d.id.type === 'ObjectPattern') for (const p of d.id.properties as Node[]) if (p.type === 'ObjectProperty' && p.value.type === 'Identifier') names.set(p.value.name, () => field(value(d.init), keyOf(p) ?? ''));
    }
  };
  for (const n of (program(file)?.body ?? []) as Node[]) {
    if (n.type === 'VariableDeclaration') declare(n);
    else if (n.type === 'ImportDeclaration') {
      for (const s of n.specifiers as Node[]) names.set(s.local.name, () => {
        const v = imported(n.source.value);
        // A default import of CommonJS code is all that it exports.
        if (s.type === 'ImportNamespaceSpecifier') return v;
        if (s.type === 'ImportDefaultSpecifier') return isFields(v) && Object.hasOwn(v, 'default') ? v.default : v;
        return field(v, s.imported.name ?? s.imported.value);
      });
    } else if (n.type === 'ExportNamedDeclaration') {
      if (n.declaration?.type === 'VariableDeclaration') { declare(n.declaration); for (const d of n.declaration.declarations as Node[]) if (d.id.type === 'Identifier') exported[d.id.name] = () => byName(d.id.name); }
      else if (!n.source) for (const s of n.specifiers as Node[]) exported[s.exported.name ?? s.exported.value] = () => byName(s.local.name);
    } else if (n.type === 'ExportDefaultDeclaration') exported.default = () => value(n.declaration);
    else if (n.type === 'TSExportAssignment') main = n.expression;
    else if (n.type === 'ExpressionStatement' && n.expression.type === 'AssignmentExpression' && n.expression.left.type === 'MemberExpression') {
      const { left, right } = n.expression;
      if (left.object.name === 'module' && left.property.name === 'exports') main = right;
      else if (left.object.name === 'exports' || (left.object.type === 'MemberExpression' && left.object.object.name === 'module')) exported[left.property.name] = () => value(right);
    }
  }
  return module;
}

type Patterns = (file: string) => boolean;

/** Patterns as Playwright takes them: regular expressions for the full path, and globs that may start in any folder. */
function patterns(v: Value): Patterns | undefined {
  const all = (Array.isArray(v) ? v : [v]).flatMap((p): RegExp[] => {
    if (p instanceof RegExp) return [new RegExp(p.source, p.flags.replace(/[gy]/g, ''))];
    if (typeof p !== 'string') return [];
    return [new RegExp(globToRegExp(p.startsWith('**/') ? p : `**/${p.replace(/^(\.?\/)+/, '')}`).source, 'i')];
  });
  return all.length ? f => all.some(r => r.test(f)) : undefined;
}

export interface PlaywrightConfig {
  file: string;
  /** Named as Playwright looks for it by itself. */
  standard: boolean;
  /** What tells it from others, such as `integration`. */
  label: string;
  /** How closely the config describes a file it takes, or undefined if it does not take it. */
  claim(file: string): Claim | undefined;
  /** Why it does not take a file. */
  refusal(file: string): string;
  folders: string[];
  /** Its patterns as written, or undefined for Playwright's own. */
  testMatch?: string[];
  testIgnore?: string[];
}

export interface Claim {
  /** The test folder. */
  dir: string;
  /** The config has a `testMatch` for the file. */
  matched: boolean;
  /** The config names neither a folder nor a pattern, so it takes every file that looks like a test. */
  weak: boolean;
}

/** Patterns as people wrote them. */
const written = (v: Value): string[] => (Array.isArray(v) ? v : [v]).filter(p => typeof p === 'string' || p instanceof RegExp).map(String);

const testName = /(test|spec)\.[cm]?[jt]sx?$/;

export function readPlaywrightConfig(file: string): PlaywrightConfig {
  let exports: Value;
  try { exports = load(file, new Map()).exports(); } catch { /* code of a shape not foreseen: go by the defaults */ }
  const found = isFields(exports) && Object.hasOwn(exports, 'default') ? exports.default : exports;
  const config = isFields(found) ? found : {};
  const dir = path.dirname(file);
  const listed = Array.isArray(config.projects) ? config.projects.map(p => (isFields(p) ? p : {})) : [];
  const projects = (listed.length ? listed : [{}]).map((p: Fields) => {
    const first = (key: string) => [p[key], config[key]].find(v => v !== undefined && v !== unknown);
    const testDir = first('testDir');
    return { dir: typeof testDir === 'string' ? path.resolve(dir, testDir) : dir, named: typeof testDir === 'string', match: patterns(first('testMatch')), ignore: patterns(first('testIgnore')), matchText: written(first('testMatch')), ignoreText: written(first('testIgnore')) };
  });
  const name = path.basename(file);
  const inside = (p: typeof projects[number], f: string) => f.startsWith(p.dir.endsWith(path.sep) ? p.dir : p.dir + path.sep);
  const unique = (list: string[]) => [...new Set(list)];
  const own = unique(projects.flatMap(p => (p.match ? p.matchText : [])));
  const ignored = unique(projects.flatMap(p => p.ignoreText));
  return {
    folders: unique(projects.map(p => p.dir)),
    ...(own.length ? { testMatch: [...own, ...(projects.some(p => !p.match) ? ['*.test.*', '*.spec.*'] : [])] } : {}),
    ...(ignored.length ? { testIgnore: ignored } : {}),
    refusal(f) {
      const full = f.split(path.sep).join('/');
      const here = projects.filter(p => inside(p, f));
      if (!here.length) return `is for tests in ${unique(projects.map(p => path.relative(dir, p.dir).split(path.sep).join('/') || '.')).join(', ')}`;
      const left = here.find(p => (p.match ? p.match(full) : testName.test(full)) && p.ignore?.(full));
      if (left) return `leaves it out with testIgnore (${left.ignoreText.join(', ')})`;
      return `takes files named ${unique(here.flatMap(p => (p.match ? p.matchText : ['*.test.*', '*.spec.*']))).join(', ')}`;
    },
    file, standard: standard.test(name),
    label: name.replace(/\.[cm]?[jt]s$/, '').replace(/^playwright[.\-_]?/, '').replace(/(^|\.)config(?=\.|$)/, '').replace(/^\./, ''),
    claim(f) {
      const full = f.split(path.sep).join('/');
      const takes = projects.filter(p => inside(p, f) && (p.match ? p.match(full) : testName.test(full)) && !p.ignore?.(full));
      if (!takes.length) return undefined;
      const closest = takes.reduce((a, b) => (b.dir.length > a.dir.length ? b : a));
      return { dir: closest.dir, matched: takes.some(p => p.match), weak: takes.every(p => !p.match && !p.named) };
    },
  };
}

/**
 * The config that runs a file. Several can take it; one is chosen, so that no test is listed or run twice:
 * the one with the closest test folder, then one whose `testMatch` names the file, then the standard config.
 */
export function configFor(file: string, configs: readonly PlaywrightConfig[]): { config: PlaywrightConfig; claim: Claim } | undefined {
  return configs.flatMap(config => { const claim = config.claim(file); return claim ? [{ config, claim }] : []; })
    .sort((a, b) => b.claim.dir.length - a.claim.dir.length || Number(b.claim.matched) - Number(a.claim.matched) || Number(b.config.standard) - Number(a.config.standard) || a.config.file.localeCompare(b.config.file))[0];
}
