import * as path from 'node:path';
import { featureTests, parseFeature } from '../bdd/gherkin';
import type { LanguageAdapter, ScanContext, ScanOutput } from '../languages/adapter';
import { scanCSharp } from './csharp';
import { buildFilter } from './filter';
import { findProjectFiles, projectSourceFiles, readTestProject, skippedDirs, type TestProject } from './projects';
import { buildProject, runProject } from './runner';

const dotnetPath = (settings: <T>(key: string, fallback: T) => T) => settings('dotnetPath', '').trim() || 'dotnet';

/** Reads a project's tests from its C# and feature files. */
export function scanDotnetProject(p: TestProject, context: ScanContext): ScanOutput {
  const files = projectSourceFiles(p.dir, context.projectDirs);
  const features = new Set(p.bdd ? files.filter(f => f.endsWith('.feature')) : []);
  const out: ScanOutput = { tests: [], classes: [], notes: [] };
  for (const file of files) {
    const isFeature = file.endsWith('.feature');
    if (isFeature && !p.bdd) continue;
    // Reqnroll's generated code-behind repeats the feature's tests; the feature file is the source.
    if (file.endsWith('.feature.cs') && features.has(file.slice(0, -3))) continue;
    let text: string;
    try { text = context.read(file); } catch (e) { out.notes.push(`Could not read ${file}: ${(e as Error).message}`); continue; }
    if (isFeature) {
      const feature = parseFeature(text);
      if (!feature) continue;
      if (feature.language) { out.notes.push(`${file}: only English Gherkin keywords are read; "# language: ${feature.language}" is skipped.`); continue; }
      const rel = path.relative(p.dir, path.dirname(file)).split(path.sep).filter(Boolean);
      const f = featureTests(feature, p.rootNamespace, rel);
      out.classes.push({ className: f.className, file, line: f.line, column: f.column, title: f.title });
      out.tests.push(...f.tests.map(t => ({ ...t, file })));
      continue;
    }
    const scan = scanCSharp(text);
    // Tests declared in an abstract class run under each derived class; results add them there.
    const abstract = new Set(scan.classes.filter(c => c.abstract).map(c => c.className));
    for (const c of scan.classes) if (!c.abstract) out.classes.push({ className: c.className, file, line: c.line, column: c.column });
    out.tests.push(...scan.tests.filter(t => !abstract.has(t.className)).map(t => ({ ...t, file })));
  }
  return out;
}

export const dotnetAdapter: LanguageAdapter<TestProject> = {
  id: 'dotnet',
  label: '.NET',
  watch: ['**/*.{cs,csproj,feature}'],
  isProjectFile: f => f.endsWith('.csproj'),
  isSourceFile: f => /\.(cs|feature)$/.test(f),
  skippedDirs,
  debugger: { extension: 'ms-dotnettools.csharp', name: 'C#' },

  findProjects(root) {
    const files = findProjectFiles(root);
    return { projects: files.map(readTestProject).filter((p): p is TestProject => !!p), projectDirs: [...new Set(files.map(f => path.dirname(f)))] };
  },

  scan: scanDotnetProject,

  async build(project, c) {
    const r = await buildProject({ dotnet: dotnetPath(c.settings), project: project.path, env: c.env, signal: c.signal, onOutput: c.onOutput });
    return { ok: r.exitCode === 0, cancelled: r.cancelled, errors: r.errors };
  },

  async run(project, c) {
    const filter = c.selectors ? buildFilter(c.selectors) : undefined;
    if (filter) c.onOutput(`Filter: ${filter}`);
    const stop = new AbortController();
    const r = await runProject({
      dotnet: dotnetPath(c.settings), project: project.path, filter, env: c.env, resultsDir: c.resultsDir, build: false, debug: c.debug,
      extraArgs: c.settings<string[]>('extraTestArguments', []).filter(a => typeof a === 'string'),
      signal: AbortSignal.any([c.signal, stop.signal]), onOutput: c.onOutput, onLive: c.onLive,
      onDebugProcess: async pid => {
        c.onOutput(`Attaching the debugger to test host process ${pid}…`);
        const session = await c.startDebugging({ type: 'coreclr', request: 'attach', processId: pid });
        if (!session.started) { c.onOutput('The debugger could not attach; stopping the run.'); stop.abort(); }
      },
    });
    return { cancelled: r.cancelled, results: r.trx.results, messages: r.trx.messages };
  },
};
