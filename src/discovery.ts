import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { featureTests, parseFeature } from './bdd/gherkin';
import { scanCSharp } from './dotnet/csharp';
import { findProjectFiles, owningProject, projectSourceFiles, readTestProject, type TestProject } from './dotnet/projects';
import type { TestModel } from './model';

/** Finds test projects in the workspace, reads their tests from source and keeps them current. */
export class Discovery implements vscode.Disposable {
  private projects: TestProject[] = [];
  /** Every project folder, test or not, so a project's files exclude nested projects. */
  private allProjectDirs: string[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private pendingFiles = new Set<string>();
  private pendingFull = false;
  private timer: NodeJS.Timeout | undefined;
  private scanning: Promise<void> | undefined;
  readonly ready: Promise<void>;

  constructor(private readonly model: TestModel, private readonly log: vscode.OutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{cs,csproj,feature}');
    const changed = (uri: vscode.Uri) => this.queue(uri.fsPath);
    this.disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      vscode.workspace.onDidChangeWorkspaceFolders(() => { this.pendingFull = true; this.schedule(); }),
      vscode.workspace.onDidSaveTextDocument(d => { if (d.uri.scheme === 'file' && /\.(cs|feature)$/.test(d.fileName)) this.model.markOutdated(d.fileName); }));
    this.ready = this.refresh();
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }

  /** Rescans everything. */
  refresh(): Promise<void> {
    const run = async () => {
      const folders = vscode.workspace.workspaceFolders?.filter(f => f.uri.scheme === 'file') ?? [];
      const files = folders.flatMap(f => findProjectFiles(f.uri.fsPath));
      this.allProjectDirs = [...new Set(files.map(f => path.dirname(f)))];
      const found = files.map(readTestProject).filter((p): p is TestProject => !!p);
      for (const old of this.projects) if (!found.some(p => p.path === old.path)) this.model.removeProject(old.path);
      this.projects = found;
      for (const p of found) this.scanProject(p);
      this.log.appendLine(`Found ${found.length} test project${found.length === 1 ? '' : 's'} with ${this.model.allTests().length} tests.`);
    };
    this.scanning = (this.scanning ?? Promise.resolve()).then(run, run);
    return this.scanning;
  }

  get testProjects(): readonly TestProject[] { return this.projects; }

  private scanProject(p: TestProject): void {
    const files = projectSourceFiles(p.dir, this.allProjectDirs);
    const features = new Set(p.bdd ? files.filter(f => f.endsWith('.feature')) : []);
    const classes: { className: string; file: string; line: number; column: number; title?: string }[] = [];
    const tests: Parameters<TestModel['setProject']>[1] = [];
    for (const file of files) {
      const isFeature = file.endsWith('.feature');
      if (isFeature && !p.bdd) continue;
      // Reqnroll's generated code-behind repeats the feature's tests; the feature file is the source.
      if (file.endsWith('.feature.cs') && features.has(file.slice(0, -3))) continue;
      let text: string;
      try {
        const doc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === file && d.isDirty);
        text = doc ? doc.getText() : fs.readFileSync(file, 'utf8');
      } catch (e) {
        this.log.appendLine(`Could not read ${file}: ${(e as Error).message}`);
        continue;
      }
      if (isFeature) {
        const feature = parseFeature(text);
        if (!feature) continue;
        if (feature.language) { this.log.appendLine(`${file}: only English Gherkin keywords are read; "# language: ${feature.language}" is skipped.`); continue; }
        const rel = path.relative(p.dir, path.dirname(file)).split(path.sep).filter(Boolean);
        const f = featureTests(feature, p.rootNamespace, rel);
        classes.push({ className: f.className, file, line: f.line, column: f.column, title: f.title });
        tests.push(...f.tests.map(t => ({ ...t, file })));
        continue;
      }
      const scan = scanCSharp(text);
      // Tests declared in an abstract class run under each derived class; results add them there.
      const abstract = new Set(scan.classes.filter(c => c.abstract).map(c => c.className));
      for (const c of scan.classes) if (!c.abstract) classes.push({ className: c.className, file, line: c.line, column: c.column });
      tests.push(...scan.tests.filter(t => !abstract.has(t.className)).map(t => ({ ...t, file })));
    }
    this.model.setProject({ path: p.path, name: p.name, framework: p.framework, bdd: p.bdd }, tests, classes);
  }

  private queue(file: string): void {
    if (file.endsWith('.csproj')) this.pendingFull = true;
    else this.pendingFiles.add(file);
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 300);
  }

  private async flush(): Promise<void> {
    if (this.pendingFull) {
      this.pendingFull = false;
      this.pendingFiles.clear();
      await this.refresh();
      return;
    }
    const projects = new Set<TestProject>();
    for (const f of this.pendingFiles) { const p = owningProject(f, this.projects); if (p) projects.add(p); }
    this.pendingFiles.clear();
    await this.scanning;
    for (const p of projects) this.scanProject(p);
  }
}
