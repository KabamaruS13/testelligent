import * as fs from 'node:fs';
import * as path from 'node:path';
import { byDefault, config, type Rule } from '../languages/explain';
import { listFiles } from '../languages/files';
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
  rules?: Rule[];
}

export const skippedDirs = new Set(['bin', 'obj', 'node_modules', '.git', '.vs', '.idea', '.vscode', 'TestResults', 'packages']);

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
  return listFiles(root, name => name.endsWith('.csproj'), { skip: skippedDirs });
}

/** Reads a project file and returns it if it is a test project. */
export function readTestProject(file: string): TestProject | undefined {
  let xml: string;
  try { xml = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
  const { isTest, framework, bdd } = classifyProject(xml);
  if (!isTest) return undefined;
  const name = path.basename(file, '.csproj');
  const rootNamespace = /<RootNamespace>\s*([^<]+?)\s*<\/RootNamespace>/i.exec(xml)?.[1] ?? name.replace(/ /g, '_');
  const rules: Rule[] = [
    { name: 'Framework', values: [framework ? { xunit: 'xUnit', nunit: 'NUnit', mstest: 'MSTest' }[framework] : 'Not known from the project file'], source: config(file) },
    { name: 'Test files', values: bdd ? ['**/*.cs', '**/*.feature'] : ['**/*.cs'], source: byDefault('.NET') },
    ...(bdd ? [{ name: 'Gherkin', values: [bdd === 'reqnroll' ? 'Reqnroll' : 'SpecFlow'], source: config(file) }] : []),
  ];
  return { path: file, name, dir: path.dirname(file), framework, rootNamespace, rules, ...(bdd ? { bdd } : {}) };
}

/**
 * The C# and feature files that belong to a project: everything under its folder, except build output
 * and folders that hold another project (SDK-style projects include **\/*.cs by default).
 */
export function projectSourceFiles(projectDir: string, allProjectDirs: readonly string[]): string[] {
  return listFiles(projectDir, name => name.endsWith('.cs') || name.endsWith('.feature'), { skip: skippedDirs, nested: allProjectDirs });
}
