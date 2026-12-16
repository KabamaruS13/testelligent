import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LanguageAdapter, Settings, SourceProject } from './languages/adapter';
import { projectsAbove } from './languages/files';
import type { TestModel } from './model';
import { discoveryReport, explainFile, type DiscoveryReport, type FileReport, type Found, type ReportContext } from './report';

/** Finds test projects of every language in the workspace, reads their tests from source and keeps them current. */
export class Discovery implements vscode.Disposable {
  private found: Found[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private pendingFiles = new Set<string>();
  private pendingFull = false;
  private timer: NodeJS.Timeout | undefined;
  private scanning: Promise<void> | undefined;
  readonly ready: Promise<void>;
  /** What the last scan of each project had to say. */
  private readonly notes = new Map<string, string[]>();
  private readonly scanned = new vscode.EventEmitter<void>();
  /** Projects or their tests were read again. */
  readonly onDidScan = this.scanned.event;
  private readonly adapters: readonly LanguageAdapter[];

  constructor(private readonly model: TestModel, private readonly log: vscode.OutputChannel, private readonly all: readonly LanguageAdapter[], private readonly off: readonly string[], private readonly settings: Settings) {
    const adapters = this.adapters = all.filter(a => !off.includes(a.id));
    this.disposables.push(this.scanned);
    for (const a of adapters) for (const glob of a.watch) {
      const watcher = vscode.workspace.createFileSystemWatcher(glob);
      const on = (comesOrGoes: boolean) => (uri: vscode.Uri) => this.queue(a, uri, comesOrGoes);
      this.disposables.push(watcher, watcher.onDidChange(on(false)), watcher.onDidCreate(on(true)), watcher.onDidDelete(on(true)));
    }
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => { this.pendingFull = true; this.schedule(); }),
      vscode.workspace.onDidSaveTextDocument(d => { if (d.uri.scheme === 'file' && adapters.some(a => a.isSourceFile(d.fileName))) this.model.markOutdated(d.fileName); }));
    this.ready = this.refresh();
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }

  /** The adapter and project behind a project path. */
  project(projectPath: string): { adapter: LanguageAdapter; project: SourceProject } | undefined {
    for (const f of this.found) {
      const project = f.projects.find(p => p.path === projectPath);
      if (project) return { adapter: f.adapter, project };
    }
    return undefined;
  }

  private reportContext(): ReportContext {
    return { adapters: this.all, off: this.off, found: this.found, notes: this.notes, model: this.model, roots: this.roots(), settings: this.settings, read: f => this.read(f) };
  }

  /** What was found, and by which rules. */
  report(): DiscoveryReport { return discoveryReport(this.reportContext()); }

  /** Why a file is listed or not. */
  explain(file: string): FileReport { return explainFile(file, this.reportContext()); }

  /** Endings of the files that can hold tests. */
  get extensions(): string[] { return [...new Set(this.adapters.flatMap(a => a.extensions))]; }

  private roots(): string[] { return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath); }

  /** A file's text, with changes that are not saved yet. */
  private read(file: string): string {
    return vscode.workspace.textDocuments.find(d => d.uri.fsPath === file && d.isDirty)?.getText() ?? fs.readFileSync(file, 'utf8');
  }

  /** Rescans everything. */
  refresh(): Promise<void> {
    const run = async () => {
      const roots = this.roots();
      const found = this.adapters.map((adapter): Found => {
        const projects = new Map<string, SourceProject>();
        const projectDirs = new Set<string>();
        for (const root of roots) {
          try {
            const r = adapter.findProjects(root, this.settings);
            for (const p of r.projects) projects.set(p.path, { ...p, root });
            for (const d of r.projectDirs) projectDirs.add(d);
          } catch (e) {
            this.log.appendLine(`Could not look for ${adapter.label} projects in ${root}: ${(e as Error).message}`);
          }
        }
        return { adapter, projects: [...projects.values()], projectDirs: [...projectDirs] };
      });
      const current = new Set(found.flatMap(f => f.projects.map(p => p.path)));
      for (const old of this.found.flatMap(f => f.projects)) if (!current.has(old.path)) { this.model.removeProject(old.path); this.notes.delete(old.path); }
      this.found = found;
      for (const f of found) for (const p of f.projects) this.scan(f, p);
      const count = current.size;
      this.log.appendLine(`Found ${count} test project${count === 1 ? '' : 's'} with ${this.model.allTests().length} tests.`);
      this.scanned.fire();
    };
    this.scanning = (this.scanning ?? Promise.resolve()).then(run, run);
    return this.scanning;
  }

  private scan(f: Found, p: SourceProject): void {
    try {
      const r = f.adapter.scan(p, { projectDirs: f.projectDirs, read: file => this.read(file) });
      this.notes.set(p.path, r.notes);
      for (const note of r.notes) this.log.appendLine(note);
      this.model.setProject({ path: p.path, name: p.name, language: f.adapter.id, framework: p.framework, bdd: p.bdd, file: p.file, dir: p.dir, fileNamespaces: p.fileNamespaces }, r.tests, r.classes);
    } catch (e) {
      this.log.appendLine(`Could not read the tests of ${p.name}: ${(e as Error).message}`);
      this.notes.set(p.path, [`Its tests could not be read: ${(e as Error).message}`]);
    }
  }

  private queue(adapter: LanguageAdapter, uri: vscode.Uri, comesOrGoes: boolean): void {
    const folders = path.dirname(vscode.workspace.asRelativePath(uri, false)).split(/[\\/]/);
    if (folders.some(f => f.length > 1 && f.startsWith('.') && f !== '..' || adapter.skippedDirs.has(f))) return;
    const file = uri.fsPath;
    // A test file outside every known project may be the first of a new one.
    const known = this.found.some(f => f.adapter === adapter && projectsAbove(file, f.projects).length);
    if (adapter.isProjectFile(file) || comesOrGoes && (adapter.filesDecideProjects || !known)) this.pendingFull = true;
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
    const files = [...this.pendingFiles];
    this.pendingFiles.clear();
    await this.scanning;
    for (const f of this.found) {
      const touched = new Set(files.filter(x => f.adapter.isSourceFile(x)).flatMap(x => projectsAbove(x, f.projects)));
      for (const p of touched) this.scan(f, p);
    }
    this.scanned.fire();
  }
}
