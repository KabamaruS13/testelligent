/** What discovery found and why, as data for the Test Discovery page. Plain TypeScript, no VS Code. */

import * as path from 'node:path';
import type { LanguageAdapter, Settings, SourceProject } from './languages/adapter';
import { Checks, listed, relativeTo, type Check, type Rule } from './languages/explain';
import type { TestModel } from './model';
import { frameworkLabel } from './tree';

export interface Found { adapter: LanguageAdapter; projects: SourceProject[]; projectDirs: string[] }

export interface ProjectReport {
  path: string;
  name: string;
  framework?: string;
  /** Its folder, for people. */
  folder: string;
  /** The file that stands for the project. */
  file?: string;
  tests: number;
  rules: Rule[];
  /** Files with tests. */
  files: { file: string; shown: string; tests: number }[];
  /** Things the last scan had to say, such as files it could not read. */
  notes: string[];
}

export interface DiscoveryReport {
  languages: { id: string; label: string; off: boolean; skipped: string[]; projects: ProjectReport[] }[];
}

export interface FileReport {
  file: string;
  shown: string;
  tests: number;
  /** The answer in one sentence. */
  summary: string;
  answers: { language: string; project?: string; checks: Check[] }[];
}

export interface ReportContext {
  adapters: readonly LanguageAdapter[];
  /** Languages switched off in the settings. */
  off: readonly string[];
  found: readonly Found[];
  notes: ReadonlyMap<string, readonly string[]>;
  model: TestModel;
  roots: readonly string[];
  settings: Settings;
  read(file: string): string;
}

/** The workspace folder that holds a file; the innermost, should folders be nested. */
const rootOf = (file: string, roots: readonly string[]) => [...roots].filter(r => file.startsWith(r + path.sep)).sort((a, b) => b.length - a.length)[0];

/** A path below its workspace folder, with that folder's name in front when there are several. */
function shownPath(file: string, roots: readonly string[]): string {
  const root = roots.includes(file) ? file : rootOf(file, roots);
  if (!root) return file;
  const relative = relativeTo(root, file);
  return roots.length < 2 ? relative : relative === '.' ? path.basename(root) : `${path.basename(root)}/${relative}`;
}

export function discoveryReport(c: ReportContext): DiscoveryReport {
  return {
    languages: c.adapters.map(adapter => ({
      id: adapter.id, label: adapter.label, off: c.off.includes(adapter.id), skipped: [...adapter.skippedDirs].filter(d => !d.startsWith('.')).sort(),
      projects: (c.found.find(f => f.adapter === adapter)?.projects ?? []).map((p): ProjectReport => {
        const tests = c.model.projectTests(p.path);
        const counts = new Map<string, number>();
        for (const t of tests) if (t.file) counts.set(t.file, (counts.get(t.file) ?? 0) + 1);
        const framework = c.model.projects.get(p.path)?.framework ?? p.framework;
        return {
          path: p.path, name: p.name, framework: framework && (frameworkLabel[framework] ?? framework), folder: shownPath(p.dir ?? path.dirname(p.path), c.roots), file: p.file ?? (path.isAbsolute(p.path) && !p.path.includes('#') ? p.path : undefined),
          tests: tests.length, rules: p.rules ?? [], notes: [...c.notes.get(p.path) ?? []],
          files: [...counts].map(([file, n]) => ({ file, shown: relativeTo(p.dir, file), tests: n })).sort((a, b) => (a.shown < b.shown ? -1 : 1)),
        };
      }).sort((a, b) => a.name.localeCompare(b.name)),
    })),
  };
}

/** Folders no language looks in, or that this one leaves out. */
function skippedFolder(file: string, root: string, adapter: LanguageAdapter): string | undefined {
  return relativeTo(root, path.dirname(file)).split('/').find(f => (f.length > 1 && f.startsWith('.')) || adapter.skippedDirs.has(f));
}

/** Everything a language checks for a file, short of whether tests were found in it. */
export function checkFile(file: string, adapter: LanguageAdapter, root: string, found: Pick<Found, 'projects' | 'projectDirs'>, c: Pick<ReportContext, 'settings' | 'read'>): Checks {
  const checks = new Checks();
  const skipped = skippedFolder(file, root, adapter);
  if (skipped) checks.no(`The folder "${skipped}" is left out.`, skipped.startsWith('.') ? 'Folders whose name starts with a dot are never searched.' : `For ${adapter.label}, folders with this name usually hold build output or other people's code.`);
  else {
    try { adapter.explain(file, checks, { root, projects: found.projects, projectDirs: found.projectDirs, settings: c.settings, read: c.read }); } catch (e) { checks.no(`It could not be checked: ${(e as Error).message}`); }
  }
  return checks;
}

/** Tells whether a file's tests are listed, and what decided it. */
export function explainFile(file: string, c: ReportContext): FileReport {
  const tests = c.model.allTests().filter(t => t.file === file);
  const base = { file, shown: shownPath(file, c.roots), tests: tests.length, answers: [] };
  const root = rootOf(file, c.roots);
  if (!root) return { ...base, summary: 'It is outside the folders open in VS Code, so it is not searched.' };
  const ending = path.extname(file);
  let adapters = c.adapters.filter(a => a.extensions.includes(ending));
  if (!adapters.length) return { ...base, summary: `Testelligent has no tests to look for in ${ending ? `${ending} files` : 'files like this'}.` };
  // Feature files can belong to any language; the ones the workspace uses matter, and those switched off may explain it.
  const used = adapters.filter(a => c.off.includes(a.id) || c.found.some(f => f.adapter === a && f.projects.length));
  if (adapters.length > 1 && used.length) adapters = used;

  const answers = adapters.map(adapter => {
    if (c.off.includes(adapter.id)) {
      const checks = new Checks();
      checks.no(`${adapter.label} is switched off.`, 'Change the setting testelligent.disabledLanguages, then reload the window.');
      return { adapter, checks, tests: 0 };
    }
    const found = c.found.find(f => f.adapter === adapter) ?? { projects: [], projectDirs: [] };
    const checks = checkFile(file, adapter, root, found, c);
    const own = tests.filter(t => t.project === checks.project);
    if (checks.passed) {
      if (own.length) checks.yes(`${own.length} test${own.length === 1 ? ' was' : 's were'} found in it.`);
      else {
        const note = (c.notes.get(checks.project ?? '') ?? []).find(n => n.includes(file));
        checks.no('No tests were found in it.', note ?? `Testelligent looks for ${adapter.testsLookLike}`);
      }
    }
    return { adapter, checks, tests: own.length };
  });
  const passed = answers.filter(a => a.checks.passed);
  const shown = (passed.length ? passed : tests.length ? [] : answers).map(({ adapter, checks }) => ({
    language: adapter.label, project: checks.passed ? c.model.projects.get(checks.project!)?.name : undefined, checks: checks.list,
  }));
  const projects = [...new Set(tests.map(t => c.model.projects.get(t.project)?.name ?? t.project))];
  const reason = shown.length === 1 ? shown[0].checks.find(x => !x.ok)?.text : undefined;
  const summary = tests.length ? `Its ${tests.length === 1 ? 'test is' : `${tests.length} tests are`} listed under ${listed(projects)}.` : `Not listed. ${reason ?? 'None of the languages in this workspace takes it.'}`;
  return { ...base, summary, answers: shown };
}
