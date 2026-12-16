import * as fs from 'node:fs';
import * as path from 'node:path';
import { slashes } from '../bdd/features';
import type { Settings, SourceProject } from '../languages/adapter';
import { listFiles } from '../languages/files';
import { argumentRules, byDefault, config, listed, relativeTo, type Checks, type Rule, type RuleSource } from '../languages/explain';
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

export const labels: Record<JsFramework, string> = { jest: 'Jest', vitest: 'Vitest', mocha: 'Mocha', playwright: 'Playwright Test', cucumber: 'Cucumber.js' };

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

interface Matcher { test(relative: string): boolean; patterns: string[]; source: RuleSource }

/** Says whether a framework would take a file of this package as a test file, from its config or else its defaults. */
function matcher(framework: 'jest' | 'vitest' | 'mocha', p: Package, configFile: string | undefined): Matcher {
  const configText = configFile ? read(configFile) : '';
  const packageFile = path.join(p.dir, 'package.json');
  const any = (globs: string[]) => { const all = globs.map(g => globToRegExp(g.replace(/^<rootDir>\//, '').replace(/^<rootDir>/, ''))); return (f: string) => all.some(r => r.test(f)); };
  const list = (v: unknown): string[] => (Array.isArray(v) ? v as unknown[] : [v]).filter((x): x is string => typeof x === 'string');
  const own = (inPackage: string[], inConfig: string[], test: (patterns: string[]) => (f: string) => boolean): Matcher | undefined => {
    const patterns = [...inPackage, ...inConfig];
    return patterns.length ? { test: test(patterns), patterns, source: config(inConfig.length && configFile ? configFile : packageFile) } : undefined;
  };
  const standard = (globs: string[], shown: string[]): Matcher => ({ test: any(globs), patterns: shown, source: byDefault(labels[framework]) });
  if (framework === 'jest') {
    try {
      const byRegex = own(list(p.json.jest?.testRegex), configStrings(configText, 'testRegex'), regex => { const all = regex.map(r => new RegExp(r)); return f => all.some(r => r.test('/' + f)); });
      if (byRegex) return byRegex;
    } catch { /* fall back to the defaults */ }
    const positive = (globs: string[]) => globs.filter(g => !g.startsWith('!'));
    return own(positive(list(p.json.jest?.testMatch)), positive(configStrings(configText, 'testMatch')), any)
      ?? standard(['**/__tests__/**/*.?([cm])[jt]s?(x)', '**/?(*.)+(spec|test).?([cm])[jt]s?(x)'], ['**/__tests__/**', '*.test.*', '*.spec.*']);
  }
  if (framework === 'vitest') {
    return own([], configStrings(/\btest\s*:\s*\{([\s\S]*)/.exec(configText)?.[1] ?? '', 'include'), any) ?? standard(['**/*.{test,spec}.?(c|m)[jt]s?(x)'], ['*.test.*', '*.spec.*']);
  }
  const inScript = [...String(p.json.scripts?.test ?? '').matchAll(/\bmocha\b([^&|;]*)/g)].flatMap(m => m[1].split(/\s+/).map(w => w.replace(/^["']|["']$/g, '')).filter(w => /^[^-].*(\/|\*|\.[cm]?[jt]s$)/.test(w)));
  // A folder stands for the files directly in it.
  const files = (specs: string[]) => specs.map(s => s.replace(/^\.\//, '')).flatMap(s => (script.test(s) || s.includes('*') ? [s] : [`${s.replace(/\/$/, '')}/*`]));
  return own([...list(p.json.mocha?.spec), ...inScript], [...configStrings(configText, 'spec'), ...yamlList(configText, 'spec')], specs => any(files(specs)))
    ?? standard(['test/*.{js,cjs,mjs}', 'test/*.ts', 'test/**/*.{test,spec}.?(c|m)[jt]s'], ['test/*', 'test/**/*.test.*', 'test/**/*.spec.*']);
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

/** Where a file belongs. */
interface Place { p: Package; framework: JsFramework; /** A Playwright config that runs must name. */ named?: PlaywrightConfig }

const keyOf = ({ p, framework, named }: Place) => `${p.dir}#${framework}${named ? `:${slashes(path.relative(p.dir, named.file))}` : ''}`;

/** Reads the packages and configs under a folder, and tells which of them runs a file. */
function readWorkspace(root: string) {
  const start = path.resolve(root);
  const files = listFiles(start, n => n === 'package.json' || script.test(n) || isConfig(n) || n.endsWith('.feature'), { skip: skippedDirs });
  const dirs = files.filter(f => path.basename(f) === 'package.json').map(f => path.dirname(f));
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
  const configOf = (p: Package, f: JsFramework): string | undefined => {
    const name = p.files.find(n => configs[f].test(n)) ?? (f === 'vitest' ? p.files.find(n => /^vite\.config\./.test(n)) : undefined);
    return name && path.join(p.dir, name);
  };
  // Playwright owns the files its configs take, whatever they import their `test` from.
  const playwright = files.filter(f => playwrightConfig.test(path.basename(f))).flatMap(f => { const p = around(f)[0]; return p ? [{ package: p, config: readPlaywrightConfig(f) }] : []; });
  const playwrightConfigs = playwright.map(p => p.config);
  const matchers = new Map<string, Matcher>();
  const matcherOf = (p: Package, framework: 'jest' | 'vitest' | 'mocha') => {
    const key = `${p.dir}#${framework}`;
    const known = matchers.get(key) ?? matcher(framework, p, configOf(p, framework));
    matchers.set(key, known);
    return known;
  };
  const named = (p: Package) => p.json.name || path.basename(p.dir);

  /** The project a file belongs to, if any. `checks` hears what decided it. */
  const place = (file: string, checks?: Checks): Place | undefined => {
    const no = (text: string, hint?: string, at?: string) => { checks?.no(text, hint, at); return undefined; };
    const name = path.basename(file);
    const packagesAround = around(file);
    const manifest = (p: Package) => path.join(p.dir, 'package.json');
    if (!packagesAround.length) return no('There is no package.json in its folder or above it.', 'Testelligent looks for tests of npm packages.');
    checks?.yes(`It is in the package ${named(packagesAround[0])}.`, manifest(packagesAround[0]));
    if (name === 'package.json' || isConfig(name)) return no('It is a config file.');
    if (name.endsWith('.feature')) {
      const p = packagesAround.find(x => x.signals.has('cucumber'));
      if (!p) return no('The package does not use Cucumber.js.', `Add ${packages.cucumber} to its dependencies.`, manifest(packagesAround[0]));
      checks?.yes(`${named(p)} uses Cucumber.js.`, configOf(p, 'cucumber') ?? manifest(p));
      return { p, framework: 'cucumber' };
    }
    if (!script.test(name) || /\.d\.[cm]?ts$/.test(name)) return no('It only declares types.');
    const unit = packagesAround.find(p => p.signals.has('jest') || p.signals.has('vitest') || p.signals.has('mocha'));
    const likely = /[.\-_](test|spec)\.|^(test|spec)\.|[\\/](__tests__|tests?|specs?|e2e)[\\/]/.test(file.slice(start.length));
    const owner = configFor(file, playwrightConfigs);
    const text = likely || owner ? read(file) : '';
    const imported = importedFramework(text);
    const refusals = () => {
      if (!checks) return;
      // Configs for the file's own folder say the most.
      const near = (c: PlaywrightConfig) => Number(c.folders.some(d => file.startsWith(d + path.sep)));
      for (const [i, p] of playwright.filter(x => packagesAround.includes(x.package)).sort((a, b) => near(b.config) - near(a.config)).entries()) checks.no(`${relativeTo(start, p.config.file)} ${p.config.refusal(file)}.`, i ? undefined : 'Change testDir, testMatch or testIgnore in the config, or give these tests a config named playwright.<name>.config.js.', p.config.file);
    };
    if (imported === 'other') return no('It uses node:test, Bun or Cypress, which Testelligent does not support.');
    // A config that names no folder or pattern takes every test file; those without a `test` of their own are the unit test framework's.
    if (imported === 'playwright' || (owner && !imported && !(owner.claim.weak && unit && !bindsTest(text)))) {
      const of = owner && playwright.find(p => p.config === owner.config)!;
      const p = of?.package ?? packagesAround.find(x => x.signals.has('playwright'));
      if (!p) return no('It imports Playwright, but no package around it depends on it.', `Add ${packages.playwright} to its dependencies.`, manifest(packagesAround[0]));
      if (!owner && !/(test|spec)\.[cm]?[jt]sx?$/.test(name)) { refusals(); return no('It imports Playwright, but no Playwright config takes it and its name does not end in .test or .spec.'); }
      if (of) checks?.yes(`${relativeTo(start, of.config.file)} takes it.`, of.config.file);
      else checks?.yes('It imports @playwright/test.', manifest(p));
      // Playwright finds only the standard config in the folder it runs in.
      return { p, framework: 'playwright', ...(of && !(of.config.standard && path.dirname(of.config.file) === p.dir) ? { named: of.config } : {}) };
    }
    const choices = ['vitest', 'jest', 'mocha'] as const;
    const p = imported ? packagesAround.find(x => x.signals.has(imported)) ?? unit : unit;
    if (!p) {
      if (playwright.some(x => packagesAround.includes(x.package))) { refusals(); return undefined; }
      return no('No package around it uses Jest, Vitest, Mocha or Playwright Test.', 'Testelligent goes by the dependencies in package.json and by config files such as jest.config.js.', manifest(packagesAround[0]));
    }
    const signals = choices.filter(c => p.signals.has(c));
    const framework = choices.find(c => c === imported) ?? signals.find(c => new RegExp(`\\b${c}\\b`).test(p.json.scripts?.test ?? '')) ?? signals[0];
    const m = matcherOf(p, framework);
    checks?.yes(`${named(p)} uses ${labels[framework]}.`, configOf(p, framework) ?? manifest(p));
    const deciding = m.source.kind === 'config' ? m.source.file : undefined;
    if (!m.test(slashes(path.relative(p.dir, file)))) {
      checks?.no(`Its path does not match ${labels[framework]}'s test files: ${listed(m.patterns)} (${m.source.label}).`, `Rename it, or set ${framework === 'jest' ? 'testMatch' : framework === 'vitest' ? 'test.include' : 'spec'} in ${labels[framework]}'s config.`, deciding);
      refusals();
      return undefined;
    }
    checks?.yes(`Its path matches ${labels[framework]}'s test files: ${listed(m.patterns)}.`, deciding);
    return { p, framework };
  };

  const rules = ({ p, framework, named: config_ }: Place, settings: Settings): Rule[] => {
    const manifest = path.join(p.dir, 'package.json');
    const extra = argumentRules(settings, 'javascript.extraArguments', framework);
    const configFile = config_?.file ?? configOf(p, framework);
    if (framework === 'cucumber') return [
      { name: 'Framework', values: ['Cucumber.js'], source: config(configFile ?? manifest) },
      { name: 'Test files', values: ['**/*.feature'], source: byDefault('Testelligent') }, ...extra];
    if (framework === 'playwright') {
      const c = config_ ?? playwrightConfigs.find(x => x.file === configFile);
      const source = c ? config(c.file, relativeTo(p.dir, c.file)) : byDefault('Playwright');
      return [
        { name: 'Framework', values: ['Playwright Test'], source: config(c?.file ?? manifest) },
        { name: 'Test folders', values: (c?.folders ?? [p.dir]).map(f => relativeTo(p.dir, f)), source },
        { name: 'Test files', values: c?.testMatch ?? ['*.test.*', '*.spec.*'], source: c?.testMatch ? source : byDefault('Playwright') },
        ...(c?.testIgnore ? [{ name: 'Left out', values: c.testIgnore, source }] : []), ...extra];
    }
    const m = matcherOf(p, framework);
    return [{ name: 'Framework', values: [labels[framework]], source: config(configFile ?? manifest) }, { name: 'Test files', values: m.patterns, source: m.source }, ...extra];
  };
  return { files, dirs, all, place, rules };
}

/** Finds the packages under a folder and which of their files belong to which framework. */
export function findJsProjects(root: string, settings: Settings = (_, fallback) => fallback): { projects: JsProject[]; projectDirs: string[] } {
  const { files, dirs, all, place, rules } = readWorkspace(root);
  if (!dirs.length) return { projects: [], projectDirs: [] };
  const found = new Map<string, JsProject>();
  /** What tells projects of one package and framework apart. */
  const labelOf = new Map<string, string>();
  for (const file of files) {
    const at = place(file);
    if (!at) continue;
    const { p, framework, named } = at;
    const key = keyOf(at);
    const config = named && slashes(path.relative(p.dir, named.file));
    const project: JsProject = found.get(key) ?? {
      path: key, name: p.json.name || path.basename(p.dir), dir: p.dir, framework, file: named?.file ?? path.join(p.dir, 'package.json'), fileNamespaces: true, files: [], rules: rules(at, settings),
      ...(framework === 'cucumber' ? { bdd: 'cucumber' } : {}), ...(config ? { config } : {}),
    };
    project.files.push(file);
    found.set(key, project);
    if (named) labelOf.set(key, named.label || path.posix.dirname(config!));
  }
  const projects = [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const p of projects) if (projects.some(o => o !== p && o.dir === p.dir)) p.name = `${all.get(p.dir)!.json.name || path.basename(p.dir)} (${p.framework}${labelOf.has(p.path) ? `: ${labelOf.get(p.path)}` : ''})`;
  return { projects, projectDirs: dirs };
}

/** Tells why a file is in a project or in none. */
export function explainJsFile(file: string, checks: Checks, root: string): void {
  const at = readWorkspace(root).place(file, checks);
  if (at) checks.project = keyOf(at);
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
