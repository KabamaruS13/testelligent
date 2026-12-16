import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Discovery } from './discovery';
import { openFile, webviewHtml } from './panel';

/** The Test Discovery page: what was found in the workspace, by which rules, and why a file is or is not listed. Read-only. */
export class DiscoveryPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  /** The file being explained. */
  private file: string | undefined;
  private lastEditor: string | undefined;
  private sent = '';
  /** The page's script runs and has asked for its state. */
  loaded = false;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly extensionUri: vscode.Uri, private readonly discovery: Discovery) {
    const remember = (e: vscode.TextEditor | undefined) => { if (e?.document.uri.scheme === 'file') { this.lastEditor = e.document.uri.fsPath; this.post(); } };
    remember(vscode.window.activeTextEditor);
    this.disposables.push(discovery.onDidScan(() => this.post()), vscode.window.onDidChangeActiveTextEditor(remember));
  }

  dispose(): void {
    this.panel?.dispose();
    for (const d of this.disposables) d.dispose();
  }

  /** Opens the page, explaining a file if one is given. */
  show(file?: string): void {
    if (file) this.file = file;
    if (this.panel) { this.panel.reveal(); this.post(); return; }
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel('testelligent.discovery', 'Test Discovery', vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [media] });
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(media, 'activity.svg');
    this.sent = '';
    panel.webview.onDidReceiveMessage(m => this.receive(m).catch(e => vscode.window.showErrorMessage(`Testelligent: ${(e as Error).message}`)));
    panel.onDidChangeViewState(() => { this.sent = ''; this.post(); });
    panel.onDidDispose(() => { this.panel = undefined; this.file = undefined; this.loaded = false; });
    panel.webview.html = webviewHtml(panel.webview, media, 'discovery', 'Test Discovery');
  }

  /** What the page shows. */
  state() {
    return {
      type: 'state', report: this.discovery.report(), file: this.file ? this.discovery.explain(this.file) : undefined,
      openFile: this.lastEditor && path.basename(this.lastEditor), workspace: !!vscode.workspace.workspaceFolders?.length,
    };
  }

  private post(): void {
    if (!this.panel?.visible) return;
    const state = this.state();
    const text = JSON.stringify(state);
    if (text === this.sent) return;
    this.sent = text;
    void this.panel.webview.postMessage(state);
  }

  private async receive(m: any): Promise<void> {
    switch (m.type) {
      case 'ready': this.loaded = true; this.sent = ''; this.post(); break;
      case 'openFile': await openFile(String(m.file), 0); break;
      case 'setting': await vscode.commands.executeCommand('workbench.action.openSettings', `@id:testelligent.${m.key}`); break;
      case 'refresh': await this.discovery.refresh(); break;
      case 'explain': this.file = typeof m.file === 'string' ? m.file : undefined; this.post(); break;
      case 'explainOpen': this.file = this.lastEditor; this.post(); break;
      case 'choose': {
        const file = await this.choose();
        if (file) { this.file = file; this.post(); }
        break;
      }
    }
  }

  private async choose(): Promise<string | undefined> {
    const endings = this.discovery.extensions.map(e => e.slice(1)).join(',');
    const items = vscode.workspace.findFiles(`**/*.{${endings}}`, '**/node_modules/**', 20_000).then(files => files
      .map(f => ({ label: path.basename(f.fsPath), description: vscode.workspace.asRelativePath(path.dirname(f.fsPath)), file: f.fsPath }))
      .sort((a, b) => a.label.localeCompare(b.label) || a.description.localeCompare(b.description)));
    return (await vscode.window.showQuickPick(items, { placeHolder: 'Which file should be checked?', matchOnDescription: true }))?.file;
  }
}
