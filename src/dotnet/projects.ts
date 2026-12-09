import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Framework } from './csharp';

export interface TestProject {
  /** Absolute path of the .csproj file. */
  path: string;
  /** Project name: the file name without extension. */
  name: string;
  dir: string;
  framework?: Framework;
  /** Namespace the project's generated code lives in: `<RootNamespace>`, or the project name. */
  rootNamespace: string;
  /** Set for Reqnroll and SpecFlow projects, whose scenarios in `.feature` files become tests. */
  bdd?: 'reqnroll' | 'specflow';
}

const skippedDirs = new Set(['bin', 'obj', 'node_modules', '.git', '.vs', '.idea', '.vscode', 'TestResults', 'packages']);

/** Decides from the project file whether it is a test project and which framework it uses. */
export function classifyProject(xml: string): { isTest: boolean; framework?: Framework; bdd?: 'reqnroll' | 'specflow' } {
  const refs = [...xml.matchAll(/<PackageReference\b[^>]*\bInclude\s*=\s*"([^"]+)"/gi)].map(m => m[1].toLowerCase());
  const sdk = /<Project\b[^>]*\bSdk\s*=\s*"([^"]+)"/i.exec(xml)?.[1].toLowerCase() ?? '';
  const sdks = [...xml.matchAll(/<Sdk\b[^>]*\bName\s*=\s*"([^"]+)"/gi)].map(m => m[1].toLowerCase());
  const has = (...names: string[]) => refs.some(r => names.includes(r));
  let framework: Framework | undefined;
  if (has('xunit', 'xunit.core', 'xunit.v3', 'xunit.v3.core', 'reqnroll.xunit', 'reqnroll.xunit.v3', 'specflow.xunit')) framework = 'xunit';
  else if (has('nunit', 'nunit3testadapter', 'reqnroll.nunit', 'specflow.nunit')) framework = 'nunit';
  else if (has('mstest', 'mstest.testframework', 'mstest.testadapter', 'reqnroll.mstest', 'specflow.mstest') || sdk.startsWith('mstest.sdk') || sdks.some(s => s.startsWith('mstest.sdk'))) framework = 'mstest';
  const bdd = refs.some(r => r.startsWith('reqnroll')) ? 'reqnroll' as const : refs.some(r => r.startsWith('specflow')) ? 'specflow' as const : undefined;
  const explicit = /<IsTestProject>\s*(true|false)\s*<\/IsTestProject>/i.exec(xml)?.[1].toLowerCase();
  if (explicit === 'false') return { isTest: false };
  const isTest = explicit === 'true' || !!framework || has('microsoft.net.test.sdk');
  return bdd ? { isTest, framework, bdd } : { isTest, framework };
}

/** Walks a folder for .csproj files, skipping build output and tool folders. */
export function findProjectFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!skippedDirs.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name));
      } else if (e.isFile() && e.name.endsWith('.csproj')) {
        found.push(path.join(dir, e.name));
      }
    }
  };
  walk(root);
  return found.sort();
}

/** Reads a project file and returns it if it is a test project. */
export function readTestProject(file: string): TestProject | undefined {
  let xml: string;
  try { xml = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
  const { isTest, framework, bdd } = classifyProject(xml);
  if (!isTest) return undefined;
  const name = path.basename(file, '.csproj');
  const rootNamespace = /<RootNamespace>\s*([^<]+?)\s*<\/RootNamespace>/i.exec(xml)?.[1] ?? name.replace(/ /g, '_');
  return { path: file, name, dir: path.dirname(file), framework, rootNamespace, ...(bdd ? { bdd } : {}) };
}

/**
 * The C# and feature files that belong to a project: everything under its folder, except build output
 * and folders that hold another project (SDK-style projects include **\/*.cs by default).
 */
export function projectSourceFiles(projectDir: string, allProjectDirs: readonly string[]): string[] {
  const others = new Set(allProjectDirs.map(d => path.resolve(d)).filter(d => d !== path.resolve(projectDir)));
  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skippedDirs.has(e.name) && !e.name.startsWith('.') && !others.has(full)) walk(full);
      } else if (e.isFile() && (e.name.endsWith('.cs') || e.name.endsWith('.feature'))) {
        files.push(full);
      }
    }
  };
  walk(projectDir);
  return files.sort();
}

/** The project that owns a file: the one whose folder is the closest parent of it. */
export function owningProject<T extends { dir: string }>(file: string, projects: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const p of projects) {
    const rel = path.relative(p.dir, file);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && (!best || p.dir.length > best.dir.length)) best = p;
  }
  return best;
}
