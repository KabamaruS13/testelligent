import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Settings, SourceProject } from '../languages/adapter';
import { argumentRules, byDefault, config as from, relativeTo, setting, type Rule } from '../languages/explain';
import { listFiles } from '../languages/files';
import { globToRegExp } from '../languages/globs';
import { scanPython } from './scan';

export interface PythonProject extends SourceProject {
  framework: 'pytest' | 'unittest' | 'behave';
  /** pytest and unittest: the file name patterns of test files. */
  patterns: string[];
  /** pytest: folders it is limited to, from `testpaths`. */
  testPaths: string[];
  /** pytest-bdd: where feature paths start, from `bdd_features_base_dir`. */
  featuresBase?: string;
  /** behave: the folder with the features and their steps. */
  featuresDir?: string;
}

export const skippedDirs = new Set(['venv', 'env', 'virtualenv', 'node_modules', '__pycache__', 'site-packages', 'build', 'dist', 'target', 'bin', 'obj']);

const markers = ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'setup.py', 'tox.ini'];
const isMarker = (name: string) => markers.includes(name);
export const isPythonProjectFile = (file: string) => isMarker(path.basename(file)) || path.basename(file) === 'behave.ini';

const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
/** Names that may make a folder a project. The framework is known only then, and takes a closer look. */
export const candidateNames = ['test*.py', '*_test.py'];
export const matchesAny = (name: string, globs: readonly string[]) => globs.some(g => globToRegExp(g).test(name));

/** A value from pytest's settings in an ini or TOML file: words on the line, on indented lines below, or a TOML list. */
export function settingWords(text: string, key: string): string[] {
  const m = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*(\\[[^\\]]*\\]|.*(?:\\r?\\n[ \\t]+\\S.*)*)`, 'm').exec(text);
  if (!m) return [];
  return m[1].replace(/#.*$/gm, '').replace(/^\[|\]$/g, '').split(/[\s,]+/).map(w => w.replace(/^["']|["']$/g, '')).filter(Boolean);
}

/** The text holding pytest's settings for a folder, if it has any. Follows pytest's own order of files. */
export function pytestConfig(dir: string): { file: string; text: string } | undefined {
  const section = (file: string, header: RegExp) => {
    const text = read(path.join(dir, file));
    const m = header.exec(text);
    if (!m) return undefined;
    const rest = text.slice(m.index + m[0].length);
    const next = rest.search(/^\[(?!\s*["'])/m);
    return { file: path.join(dir, file), text: next < 0 ? rest : rest.slice(0, next) };
  };
  return section('pytest.ini', /^\[pytest\]/m) ?? section('pyproject.toml', /^\[tool\.pytest(\.ini_options)?\]/m)
    ?? section('tox.ini', /^\[pytest\]/m) ?? section('setup.cfg', /^\[tool:pytest\]/m);
}

function projectName(dir: string): string {
  const own = /^\[project\][^[]*?^name\s*=\s*["']([^"']+)["']/ms.exec(read(path.join(dir, 'pyproject.toml')))?.[1];
  return own ?? path.basename(dir);
}

/** Finds Python projects: folders with a project file and tests, or the workspace folder itself for loose tests. */
export function findPythonProjects(root: string, choice: string = 'auto', settings: Settings = (_, fallback) => fallback): { projects: PythonProject[]; projectDirs: string[] } {
  const start = path.resolve(root);
  const files = listFiles(start, n => isMarker(n) || n.endsWith('.py') || n.endsWith('.feature') || /^requirements.*\.txt$/.test(n), { skip: skippedDirs });
  const python = files.filter(f => f.endsWith('.py') && !isMarker(path.basename(f)));
  if (!python.length) return { projects: [], projectDirs: [] };
  const dirs = [...new Set([start, ...files.filter(f => isMarker(path.basename(f))).map(f => path.dirname(f))])].sort((a, b) => b.length - a.length);
  const homeOf = (file: string) => dirs.find(d => file.startsWith(d + path.sep)) ?? start;
  const projects: PythonProject[] = [];

  for (const dir of [...dirs].sort()) {
    const own = python.filter(f => homeOf(f) === dir);
    const pytest = pytestConfig(dir);
    const config = pytest?.text;
    const patterns = config ? settingWords(config, 'python_files') : [];
    const candidates = own.filter(f => matchesAny(path.basename(f), patterns.length ? patterns : candidateNames));
    const scans = candidates.map(f => ({ file: f, scan: scanPython(read(f)) })).filter(s => s.scan.tests.length || s.scan.bdd.scenarios.length);
    if (!scans.length) continue;
    const dependencies = [path.join(dir, 'pyproject.toml'), path.join(dir, 'setup.py'), path.join(dir, 'setup.cfg'), ...files.filter(f => f.endsWith('.txt') && homeOf(f) === dir)].map(read).join('\n');
    const usesPytest = config !== undefined || /\bpytest\b/.test(dependencies) || own.some(f => path.basename(f) === 'conftest.py') || scans.some(s => s.scan.usesPytest);
    const framework = choice === 'pytest' || choice === 'unittest' ? choice : usesPytest ? 'pytest' : 'unittest';
    const marker = markers.map(m => path.join(dir, m)).find(f => files.includes(f));
    const label = framework === 'pytest' ? 'pytest' : 'unittest';
    const testPaths = framework === 'pytest' && config ? settingWords(config, 'testpaths') : [];
    const rules: Rule[] = [
      { name: 'Framework', values: [label], source: choice === framework ? setting('python.framework') : config !== undefined ? from(pytest!.file) : usesPytest ? { kind: 'config', label: 'pytest in its dependencies, conftest.py or tests' } : { kind: 'default', label: 'nothing names pytest' } },
      { name: 'Test files', values: framework === 'unittest' ? ['test*.py'] : patterns.length ? patterns : ['test_*.py', '*_test.py'], source: framework === 'pytest' && patterns.length ? from(pytest!.file) : byDefault(label) },
      { name: 'Test folders', values: testPaths.length ? testPaths : ['.'], source: testPaths.length ? from(pytest!.file) : byDefault(label) },
      ...argumentRules(settings, 'python.pytestArguments').filter(() => framework === 'pytest'),
    ];
    projects.push({
      rules, path: `${dir}#python`, name: projectName(dir), dir, framework, fileNamespaces: true, file: marker ?? scans[0].file,
      patterns: framework === 'unittest' ? ['test*.py'] : patterns.length ? patterns : ['test_*.py', '*_test.py'],
      testPaths,
      ...(scans.some(s => s.scan.bdd.scenarios.length || s.scan.bdd.bound.length) ? { bdd: 'pytest-bdd', featuresBase: config && settingWords(config, 'bdd_features_base_dir')[0] } : {}),
    });
  }

  // behave: a folder with steps/*.py that use behave, and feature files beside or below it.
  const steps = [...new Set(python.filter(f => path.basename(path.dirname(f)) === 'steps').map(f => path.dirname(f)))];
  for (const stepsDir of steps) {
    const featuresDir = path.dirname(stepsDir);
    const feature = files.find(f => f.endsWith('.feature') && f.startsWith(featuresDir + path.sep));
    if (!feature || !python.some(f => path.dirname(f) === stepsDir && /^\s*(from|import)\s+behave\b/m.test(read(f)))) continue;
    const dir = featuresDir === start ? start : path.dirname(featuresDir);
    const sameDir = projects.some(p => p.dir === dir);
    projects.push({
      path: `${featuresDir}#behave`, name: projectName(dir) + (sameDir ? ' (behave)' : ''), dir, framework: 'behave', bdd: 'behave', fileNamespaces: true,
      file: feature, patterns: [], testPaths: [], featuresDir,
      rules: [
        { name: 'Framework', values: ['behave'], source: { kind: 'config', label: `${relativeTo(dir, stepsDir)} imports it` } },
        { name: 'Test files', values: [`${relativeTo(dir, featuresDir)}/**/*.feature`], source: byDefault('behave') }, ...argumentRules(settings, 'python.behaveArguments')],
    });
  }
  return { projects, projectDirs: dirs };
}

/** The Python to use: the project's own virtual environment, or the closest one above it. */
export function findVirtualEnvironment(dir: string, stopAt?: string): string | undefined {
  const inside = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    for (const name of ['.venv', 'venv', 'env']) {
      const python = path.join(d, name, ...inside);
      if (fs.existsSync(python)) return python;
    }
    if (d === path.dirname(d) || (stopAt && d === path.resolve(stopAt))) return undefined;
  }
}
