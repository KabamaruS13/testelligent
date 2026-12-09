import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

/** Copies the sample projects to a temporary folder and runs suite.ts inside an isolated VS Code. Set VSCODE_PATH to use an installed one. */
async function main() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TESTELLIGENT_TMP ?? os.tmpdir(), 'testelligent-')));
  const workspace = path.join(base, 'Samples');
  const source = path.resolve(__dirname, '../../../test/fixtures/Samples');
  fs.cpSync(source, workspace, { recursive: true, filter: f => !/[\\/](bin|obj|TestResults)$/.test(f) });
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_PATH,
      extensionDevelopmentPath: path.resolve(__dirname, '../../..'),
      extensionTestsPath: path.resolve(__dirname, 'suite.js'),
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-extensions',
        '--user-data-dir', path.join(base, 'user'), '--extensions-dir', path.join(base, 'ext')],
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(e => { console.error(e); process.exit(1); });
