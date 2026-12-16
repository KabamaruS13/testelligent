import * as fs from 'node:fs';
import * as path from 'node:path';
import { slashes } from '../bdd/features';
import type { SourceProject } from '../languages/adapter';
import { listFiles } from '../languages/files';
import { globToRegExp } from '../languages/globs';
import { configFor, playwrightConfig, readPlaywrightConfig, type PlaywrightConfig } from './playwright';

export type JsFramework = 'jest' | 'vitest' | 'mocha' | 'playwright' | 'cucumber';

export interface JsProject extends SourceProject {
  framework: JsFramework;
  /** The project's test files, or its feature files for Cucumber. */
  files: string[];
  /** Playwright: the config to name in runs, relative to the folder, when it is not the one Playwright finds by itself. */
  config?: string;
}

export const skippedDirs = new Set(['node_modules', 'bower_components', 'dist', 'build', 'out', 'coverage', 'test-results', 'playwright-report', 'bin', 'obj', 'target', 'venv', '__pycache__']);

/** The npm package of each framework. */
export const packages: Record<JsFramework, string> = { jest: 'jest', vitest: 'vitest', mocha: 'mocha', playwright: '@playwright/test', cucumber: '@cucumber/cucumber' };

const configs: Record<JsFramework, RegExp> = {
  jest: /^jest\.config\.([cm]?[jt]s|json)$/,
  vitest: /^(vitest\.(config|workspace|projects)\.[cm]?[jt]s)$/,
  mocha: /^\.mocharc\.([cm]?js|json|jsonc|ya?ml)$/,
  playwright: playwrightConfig,
  cucumber: /^cucumber\.([cm]?js|json|ya?ml)$/,
};
const isConfig = (name: string) => Object.values(configs).some(r => r.test(name));
export const isJsProjectFile = (file: string) => path.basename(file) === 'package.json' || isConfig(path.basename(file)) || /^vite\.config\.[cm]?[jt]s$/.test(path.basename(file));

const script = /\.[cm]?[jt]sx?$/;
const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

interface Package { dir: string; json: any; files: string[]; signals: Set<JsFramework> }

/** The frameworks a package names itself: by a config file, a section in package.json, or a dependency. */
function signalsOf(json: any, names: readonly string[], dir: string): Set<JsFramework> {
  const dependencies = { ...json.dependencies, ...json.devDependencies };
  const found = new Set<JsFramework>();
  for (const f of Object.keys(packages) as JsFramework[]) {
    if (packages[f] in dependencies || names.some(n => configs[f].test(n)) || (json[f] && typeof json[f] === 'object')) found.add(f);
  }
  if (names.some(n => /^vite\.config\./.test(n) && /\btest\s*:/.test(read(path.join(dir, n))))) found.add('vitest');
  return found;
}

/** Strings in `key: 'x'` or `key: ['x', 'y']` of a config file's text. */
export function configStrings(text: string, key: string): string[] {
  const m = new RegExp(`(?:^|[\\s{,])["']?${key}["']?\\s*:\\s*(\\[[^\\]]*\\]|(["'\`])(?:(?!\\2).)*\\2)`).exec(text.replace(/^\s*\/\/.*$/gm, ''));
  return m ? [...m[1].matchAll(/(["'`])((?:(?!\1).)*)\1/g)].map(x => x[2].replace(/\\\\/g, '\\')) : [];
}

/** Says whether a framework would take a file of this package as a test file, from its config or else its defaults. */
function matcher(framework: 'jest' | 'vitest' | 'mocha', p: Package, configText: string): (relative: string) => boolean {
  const any = (globs: string[]) => { const all = globs.map(g => globToRegExp(g.replace(/^<rootDir>\//, '').replace(/^<rootDir>/, ''))); return (f: string) => all.some(r => r.test(f)); };
  const list = (v: unknown): string[] => (Array.isArray(v) ? v as unknown[] : [v]).filter((x): x is string => typeof x === 'string');
  if (framework === 'jest') {
    const regex = [...list(p.json.jest?.testRegex), ...configStrings(configText, 'testRegex')];
    if (regex.length) { try { const all = regex.map(r => new RegExp(r)); return f => all.some(r => r.test('/' + f)); } catch { /* fall back to the defaults */ } }
    const globs = [...list(p.json.jest?.testMatch), ...configStrings(configText, 'testMatch')].filter(g => !g.startsWith('!'));
    return any(globs.length ? globs : ['**/__tests__/**/*.?([cm])[jt]s?(x)', '**/?(*.)+(spec|test).?([cm])[jt]s?(x)']);
  }
  if (framework === 'vitest') {
    const globs = configStrings(/\btest\s*:\s*\{([\s\S]*)/.exec(configText)?.[1] ?? '', 'include');
    return any(globs.length ? globs : ['**/*.{test,spec}.?(c|m)[jt]s?(x)']);
  }
  const specs = [...list(p.json.mocha?.spec), ...configStrings(configText, 'spec'), ...yamlList(configText, 'spec'), ...[...String(p.json.scripts?.test ?? '').matchAll(/\bmocha\b([^&|;]*)/g)].flatMap(m => m[1].split(/\s+/).map(w => w.replace(/^["']|["']$/g, '')).filter(w => /^[^-].*(\/|\*|\.[cm]?[jt]s$)/.test(w)))];
  // A folder stands for the files directly in it.
  const globs = specs.map(s => s.replace(/^\.\//, '')).flatMap(s => (script.test(s) || s.includes('*') ? [s] : [`${s.replace(/\/$/, '')}/*`]));
  return any(globs.length ? globs : ['test/*.{js,cjs,mjs}', 'test/*.ts', 'test/**/*.{test,spec}.?(c|m)[jt]s']);
}

function yamlList(text: string, key: string): string[] {
  const m = new RegExp(`^${key}:[ \\t]*(.*(?:\\r?\\n[ \\t]*- .*)*)`, 'm').exec(text);
  return m ? m[1].split(/\r?\n/).map(l => l.replace(/^\s*- /, '').trim().replace(/^["']|["']$/g, '')).filter(l => l && !/^[[{"']/.test(l)) : [];
}

/** The framework a file names by importing it. */
function importedFramework(text: string): JsFramework | 'other' | undefined {
  const from = (name: string) => new RegExp(`(?:from\\s*|import\\s*|require\\(\\s*)["']${name}["']`).test(text);
  if (from('@playwright/test')) return 'playwright';
  if (from('vitest')) return 'vitest';
  if (from('@jest/globals')) return 'jest';
  if (from('mocha')) return 'mocha';
  return from('node:test') || from('bun:test') || from('cypress') ? 'other' : undefined;
}

/** Playwright has no global `test`, so its files import or require one, perhaps from fixtures of the project. */
const bindsTest = (text: string) => /\bimport\b[^;'"]*\btest\b[^;'"]*\bfrom\b/.test(text) || /\btest\b[^;=]*=\s*require\(/.test(text);

/** Finds the packages under a folder and which of their files belong to which framework. */
export function findJsProjects(root: string): { projects: JsProject[]; projectDirs: string[] } {
  const start = path.resolve(root);
  const files = listFiles(start, n => n === 'package.json' || script.test(n) || isConfig(n) || n.endsWith('.feature'), { skip: skippedDirs });
  const dirs = files.filter(f => path.basename(f) === 'package.json').map(f => path.dirname(f));
  if (!dirs.length) return { projects: [], projectDirs: [] };
  const all = new Map<string, Package>();
  for (const dir of dirs) {
    let json: any = {};
    try { json = JSON.parse(read(path.join(dir, 'package.json'))) ?? {}; } catch { /* half-written */ }
    const names = files.filter(f => path.dirname(f) === dir).map(f => path.basename(f));
    all.set(dir, { dir, json, files: names, signals: signalsOf(json, names, dir) });
  }
  /** Packages around a file, closest first. */
  const around = (file: string): Package[] => {
    const out: Package[] = [];
    for (let d = path.dirname(file); d.length >= start.length; d = path.dirname(d)) { const p = all.get(d); if (p) out.push(p); if (d === path.dirname(d)) break; }
    return out;
  };
  const configOf = (p: Package, f: JsFramework) => read(path.join(p.dir, p.files.find(n => configs[f].test(n)) ?? (f === 'vitest' ? p.files.find(n => /^vite\.config\./.test(n)) : undefined) ?? '\0'));

  const found = new Map<string, JsProject>();
  const add = (p: Package, framework: JsFramework, file: string, named?: PlaywrightConfig) => {
    const config = named && slashes(path.relative(p.dir, named.file));
    const key = `${p.dir}#${framework}${config ? `:${config}` : ''}`;
    const project: JsProject = found.get(key) ?? {
      path: key, name: p.json.name || path.basename(p.dir), dir: p.dir, framework, file: named?.file ?? path.join(p.dir, 'package.json'), fileNamespaces: true, files: [],
      ...(framework === 'cucumber' ? { bdd: 'cucumber' } : {}), ...(config ? { config } : {}),
    };
    project.files.push(file);
    found.set(key, project);
    if (named) labels.set(key, named.label || path.posix.dirname(config!));
  };
  /** What tells projects of one package and framework apart. */
  const labels = new Map<string, string>();

  // Playwright owns the files its configs take, whatever they import their `test` from.
  const playwright = files.filter(f => playwrightConfig.test(path.basename(f))).flatMap(f => { const p = around(f)[0]; return p ? [{ package: p, config: readPlaywrightConfig(f) }] : []; });
  const playwrightConfigs = playwright.map(p => p.config);
  const matchers = new Map<string, (relative: string) => boolean>();
  for (const file of files) {
    const name = path.basename(file);
    const packagesAround = around(file);
    if (!packagesAround.length || name === 'package.json' || isConfig(name)) continue;
    if (name.endsWith('.feature')) {
      const p = packagesAround.find(x => x.signals.has('cucumber'));
      if (p) add(p, 'cucumber', file);
      continue;
    }
    if (/\.d\.[cm]?ts$/.test(name)) continue;
    const unit = packagesAround.find(p => p.signals.has('jest') || p.signals.has('vitest') || p.signals.has('mocha'));
    const likely = /[.\-_](test|spec)\.|^(test|spec)\.|[\\/](__tests__|tests?|specs?|e2e)[\\/]/.test(file.slice(start.length));
    const owner = configFor(file, playwrightConfigs);
    if (!likely && !unit && !owner) continue;
    const text = likely || owner ? read(file) : '';
    const imported = importedFramework(text);
    if (imported === 'other') continue;
    // A config that names no folder or pattern takes every test file; those without a `test` of their own are the unit test framework's.
    if (imported === 'playwright' || (owner && !imported && !(owner.claim.weak && unit && !bindsTest(text)))) {
      const of = owner && playwright.find(p => p.config === owner.config)!;
      const p = of?.package ?? packagesAround.find(x => x.signals.has('playwright'));
      // Playwright finds only the standard config in the folder it runs in.
      if (p && (owner || /(test|spec)\.[cm]?[jt]sx?$/.test(name))) add(p, 'playwright', file, of && !(of.config.standard && path.dirname(of.config.file) === p.dir) ? of.config : undefined);
      continue;
    }
    const choices = ['vitest', 'jest', 'mocha'] as const;
    const p = imported ? packagesAround.find(x => x.signals.has(imported)) ?? unit : unit;
    if (!p) continue;
    const named = choices.filter(c => p.signals.has(c));
    const framework = choices.find(c => c === imported) ?? named.find(c => new RegExp(`\\b${c}\\b`).test(p.json.scripts?.test ?? '')) ?? named[0];
    const key = `${p.dir}#${framework}`;
    let matches = matchers.get(key);
    if (!matches) matchers.set(key, matches = matcher(framework, p, configOf(p, framework)));
    if (matches(slashes(path.relative(p.dir, file)))) add(p, framework, file);
  }

  const projects = [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const p of projects) if (projects.some(o => o !== p && o.dir === p.dir)) p.name = `${all.get(p.dir)!.json.name || path.basename(p.dir)} (${p.framework}${labels.has(p.path) ? `: ${labels.get(p.path)}` : ''})`;
  return { projects, projectDirs: dirs };
}

/** The folder of an installed npm package, looking in node_modules from a folder upwards as Node does. */
export function findPackage(name: string, from: string): string | undefined {
  for (let d = path.resolve(from); ; d = path.dirname(d)) {
    const dir = path.join(d, 'node_modules', ...name.split('/'));
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (d === path.dirname(d)) return undefined;
  }
}

/** The script behind a package's command, to run with node directly. */
export function commandOf(packageDir: string, command: string): string | undefined {
  try {
    const { bin } = JSON.parse(read(path.join(packageDir, 'package.json')));
    const file = typeof bin === 'string' ? bin : bin?.[command];
    return file && path.join(packageDir, file);
  } catch {
    return undefined;
  }
}

/** The major version of an installed package; very high if it cannot be told. */
export function majorVersion(packageDir: string): number {
  return Number(/"version"\s*:\s*"(\d+)/.exec(read(path.join(packageDir, 'package.json')))?.[1] ?? Infinity);
}
