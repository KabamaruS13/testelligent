import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

/**
 * Copies the sample projects to a temporary folder and runs suite.ts inside an isolated VS Code. Set VSCODE_PATH to use an installed one.
 * With `--debug`, runs debug.ts instead, with copies of Microsoft's C# extensions from ~/.vscode/extensions (install them first).
 */
async function main() {
  const debug = process.argv.includes('--debug');
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TESTELLIGENT_TMP ?? os.tmpdir(), 'testelligent-')));
  const workspace = path.join(base, 'Samples');
  const source = path.resolve(__dirname, '../../../test/fixtures/Samples');
  fs.cpSync(source, workspace, { recursive: true, filter: f => !/[\\/](bin|obj|TestResults)$/.test(f) });
  const extensions = path.join(base, 'ext');
  fs.mkdirSync(extensions);
  if (debug) {
    const installed = path.join(os.homedir(), '.vscode', 'extensions');
    const needed = fs.readdirSync(installed).filter(d => /^ms-dotnettools\.(csharp|vscode-dotnet-runtime)-/.test(d));
    if (!needed.some(d => d.startsWith('ms-dotnettools.csharp-'))) throw new Error('Install the C# extension (ms-dotnettools.csharp) in VS Code first.');
    for (const d of needed) fs.cpSync(path.join(installed, d), path.join(extensions, d), { recursive: true });
  }
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_PATH,
      extensionDevelopmentPath: path.resolve(__dirname, '../../..'),
      extensionTestsPath: path.resolve(__dirname, debug ? 'debug.js' : 'suite.js'),
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', ...(debug ? [] : ['--disable-extensions']),
        '--user-data-dir', path.join(base, 'user'), '--extensions-dir', extensions],
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(e => { console.error(e); process.exit(1); });
