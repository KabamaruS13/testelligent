import * as fs from 'node:fs';
import * as path from 'node:path';
import { slashes } from '../bdd/features';
import type { SourceProject } from '../languages/adapter';
import { listFiles } from '../languages/files';

export interface JvmProject extends SourceProject {
  tool: 'gradle' | 'maven';
  /** The folder the build runs from: the one with the settings file, or the outermost pom. */
  buildRoot: string;
  /** `src/<set>`: `test`, or another such as `integrationTest`. */
  sourceSet: string;
  /** Gradle's name for the module, such as `:app:core`; the module's folder for Maven. */
  module: string;
  /** The Gradle task that runs the tests. */
  task: string;
  files: string[];
  features: string[];
  /** Every source file of the build by name, to find where stack frames point. */
  sources: ReadonlyMap<string, string[]>;
  /** How many test modules the build has. */
  siblings: number;
}

export const skippedDirs = new Set(['build', 'target', 'out', 'bin', 'node_modules', 'gradle', 'obj', 'dist']);

const buildFiles = ['build.gradle', 'build.gradle.kts', 'pom.xml'];
const settingsFiles = ['settings.gradle', 'settings.gradle.kts'];
export const isJvmProjectFile = (file: string) => [...buildFiles, ...settingsFiles].includes(path.basename(file));

const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const has = (dir: string, names: readonly string[]) => names.find(n => fs.existsSync(path.join(dir, n)));

/** The folder itself and those above it. */
function* upwards(dir: string): Generator<string> {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) { yield d; if (d === path.dirname(d)) return; }
}

/** Where a Gradle module's build starts, and what the module is called there. */
function gradleModule(dir: string): { root: string; module: string } {
  let root = dir;
  for (const d of upwards(dir)) if (has(d, settingsFiles)) { root = d; break; }
  if (root === dir) return { root, module: '' };
  const settings = read(path.join(root, has(root, settingsFiles)!));
  const relative = slashes(path.relative(root, dir));
  // project(":core").projectDir = file("modules/core")
  for (const m of settings.matchAll(/project\(\s*["']([^"']+)["']\s*\)\.projectDir\s*=\s*(?:new\s+File\(\s*\w+\s*,\s*|\w*[fF]ile\(\s*)["']([^"']+)["']/g)) {
    if (path.resolve(root, m[2].replace(/^\$(rootDir|settingsDir)\//, '')) === dir) return { root, module: m[1].startsWith(':') ? m[1] : ':' + m[1] };
  }
  return { root, module: ':' + relative.split('/').join(':') };
}

/** The outermost pom that has this folder among its modules, directly or through others. */
function mavenRoot(dir: string): string {
  let root = dir;
  for (const d of upwards(path.dirname(dir))) {
    const pom = read(path.join(d, 'pom.xml'));
    if (!pom) break;
    if (/<module>/.test(pom)) root = d;
  }
  return root;
}

function gradleTask(dir: string, set: string): string {
  const build = read(path.join(dir, has(dir, buildFiles.slice(0, 2)) ?? 'build.gradle'));
  if (/com\.android\.(application|library)|libs\.plugins\.android/.test(build)) return set === 'test' ? 'testDebugUnitTest' : set;
  return set === 'commonTest' ? 'jvmTest' : set;
}

/** Finds Gradle and Maven modules with tests. */
export function findJvmProjects(root: string): { projects: JvmProject[]; projectDirs: string[] } {
  const start = path.resolve(root);
  const all = listFiles(start, n => /\.(java|kt|feature)$/.test(n) || buildFiles.includes(n), { skip: skippedDirs });
  const code = all.filter(f => /\.(java|kt)$/.test(f));
  if (!code.length) return { projects: [], projectDirs: [] };
  const sources = new Map<string, string[]>();
  for (const f of code) sources.set(path.basename(f), [...(sources.get(path.basename(f)) ?? []), f]);
  const buildDirs = new Set(all.filter(f => buildFiles.includes(path.basename(f))).map(f => path.dirname(f)));

  const found = new Map<string, JvmProject>();
  for (const file of all) {
    const m = /^(.*)[\\/]src[\\/]([^\\/]+)[\\/]/.exec(file);
    if (!m || buildFiles.includes(path.basename(file)) || !/test/i.test(m[2]) || /^(androidTest|testFixtures)/.test(m[2])) continue;
    const [, dir, sourceSet] = m;
    const key = `${dir}#${sourceSet}`;
    let p = found.get(key);
    if (!p) {
      const builder = [...upwards(dir)].find(d => d.length >= start.length ? buildDirs.has(d) : has(d, buildFiles));
      if (!builder) continue;
      const tool = has(builder, buildFiles.slice(0, 2)) ? 'gradle' : 'maven';
      if (tool === 'maven' && builder !== dir) continue;
      const place = tool === 'gradle' ? gradleModule(dir) : { root: mavenRoot(dir), module: dir };
      p = {
        path: key, name: path.basename(dir) + (sourceSet === 'test' ? '' : ` (${sourceSet})`), dir, tool, buildRoot: place.root, module: place.module, sourceSet,
        task: tool === 'gradle' ? gradleTask(dir, sourceSet) : 'test', file: path.join(builder, has(builder, buildFiles)!), files: [], features: [], sources, siblings: 0,
      };
      found.set(key, p);
    }
    (file.endsWith('.feature') ? p.features : p.files).push(file);
  }
  const projects = [...found.values()].filter(p => p.files.length);
  // Modules of different builds often share a name; their folders tell them apart.
  const names = projects.map(p => p.name);
  projects.forEach((p, i) => { if (names.filter(n => n === names[i]).length > 1) p.name = p.name.replace(path.basename(p.dir), slashes(path.relative(start, p.dir)) || path.basename(p.dir)); });
  for (const p of projects) {
    p.siblings = projects.filter(o => o.buildRoot === p.buildRoot).length;
    const used = new Set<string>();
    for (const f of p.files) {
      const text = read(f);
      if (/\borg\.testng\b/.test(text)) used.add('TestNG');
      if (/\bio\.kotest\b/.test(text)) used.add('Kotest');
      if (/\borg\.junit\b(?!\.platform\.suite)|\bkotlin\.test\b|\bjunit\.framework\b/.test(text)) used.add('JUnit');
      if (/\bio\.cucumber\b|\bIncludeEngines\(\s*"cucumber"/.test(text)) p.bdd = 'cucumber';
    }
    if (p.bdd && p.features.length) { used.add('Cucumber'); if (used.size === 2 && used.has('JUnit') && !p.files.some(f => /@(Test|ParameterizedTest)\b/.test(read(f)))) used.delete('JUnit'); }
    p.framework = [...used].sort().join(', ') || undefined;
  }
  return { projects: projects.filter(p => p.framework).sort((a, b) => a.path.localeCompare(b.path)), projectDirs: [...buildDirs] };
}

/** The command that runs a build: the project's own wrapper if it has one. */
export function buildCommand(p: JvmProject, chosen: string): string {
  if (chosen) return chosen;
  const windows = process.platform === 'win32';
  const wrapper = p.tool === 'gradle' ? (windows ? 'gradlew.bat' : 'gradlew') : windows ? 'mvnw.cmd' : 'mvnw';
  for (const d of upwards(p.buildRoot)) {
    if (fs.existsSync(path.join(d, wrapper))) return path.join(d, wrapper);
    if (d === p.root || fs.existsSync(path.join(d, '.git'))) break;
  }
  return p.tool === 'gradle' ? 'gradle' : windows ? 'mvn.cmd' : 'mvn';
}
