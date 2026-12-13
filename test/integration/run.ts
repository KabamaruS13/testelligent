import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';
import { javascriptSamples } from '../helpers/javascript';
import { testPython } from '../helpers/python';

interface Suite {
  /** Folder in test/fixtures that becomes the workspace. */
  fixture: string;
  /** Installed packages to link into the workspace rather than copy. */
  modules?: () => string;
  settings?: () => Record<string, unknown>;
  /** Extensions to copy from ~/.vscode/extensions, for debugging. */
  extensions?: { match: RegExp; needed: string };
}

const suites: Record<string, Suite> = {
  dotnet: { fixture: 'Samples' },
  'dotnet-debug': { fixture: 'Samples', extensions: { match: /^ms-dotnettools\.(csharp|vscode-dotnet-runtime)-/, needed: 'ms-dotnettools.csharp' } },
  java: { fixture: 'Java' },
  'java-debug': { fixture: 'Java', extensions: { match: /^(vscjava\.|redhat\.java-|visualstudioexptteam\.)/i, needed: 'vscjava.vscode-java-debug' } },
  javascript: { fixture: 'JavaScript', modules: javascriptSamples },
  'javascript-debug': { fixture: 'JavaScript', modules: javascriptSamples },
  swift: { fixture: 'Swift' },
  'swift-debug': { fixture: 'Swift', extensions: { match: /^llvm-vs-code-extensions\.lldb-dap-/, needed: 'llvm-vs-code-extensions.lldb-dap' } },
  go: { fixture: 'Go' },
  'go-debug': { fixture: 'Go', settings: () => ({ 'go.useLanguageServer': false, 'go.toolsManagement.checkForUpdates': 'off', 'go.survey.prompt': false }), extensions: { match: /^golang\.go-/, needed: 'golang.go' } },
  python: { fixture: 'Python', settings: () => ({ 'testelligent.python.interpreterPath': testPython() }) },
  'python-debug': { fixture: 'Python', settings: () => ({ 'testelligent.python.interpreterPath': testPython() }), extensions: { match: /^ms-python\.(debugpy|python|vscode-pylance|vscode-python-envs)-/, needed: 'ms-python.debugpy' } },
};

/**
 * Copies sample projects to a temporary folder and runs the suite of the same name inside an isolated VS Code.
 * Takes suite names as arguments. Set VSCODE_PATH to use an installed VS Code.
 */
async function runSuite(name: string) {
  const suite = suites[name];
  if (!suite) throw new Error(`Unknown suite ${name}. Known: ${Object.keys(suites).join(', ')}`);
  console.log(`\nSuite ${name}`);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TESTELLIGENT_TMP ?? os.tmpdir(), 'testelligent-')));
  const workspace = path.join(base, suite.fixture);
  const source = path.resolve(__dirname, '../../../test/fixtures', suite.fixture);
  fs.cpSync(source, workspace, { recursive: true, filter: f => !/[\\/](bin|obj|build|target|\.gradle|TestResults|node_modules|test-results|__pycache__|\.pytest_cache|\.build|\.swiftpm)$/.test(f) });
  if (suite.modules) fs.symlinkSync(path.join(suite.modules(), 'node_modules'), path.join(workspace, 'node_modules'), 'junction');
  const extensions = path.join(base, 'ext');
  fs.mkdirSync(extensions);
  if (suite.extensions) {
    const installed = path.join(os.homedir(), '.vscode', 'extensions');
    const found = fs.readdirSync(installed).filter(d => suite.extensions!.match.test(d));
    if (!found.some(d => d.startsWith(suite.extensions!.needed + '-'))) throw new Error(`Install the ${suite.extensions.needed} extension in VS Code first.`);
    for (const d of found) fs.cpSync(path.join(installed, d), path.join(extensions, d), { recursive: true });
  }
  const user = path.join(base, 'user');
  fs.mkdirSync(path.join(user, 'User'), { recursive: true });
  fs.writeFileSync(path.join(user, 'User', 'settings.json'), JSON.stringify(suite.settings?.() ?? {}));
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_PATH,
      extensionDevelopmentPath: path.resolve(__dirname, '../../..'),
      extensionTestsPath: path.resolve(__dirname, `${name}.js`),
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', ...(suite.extensions ? [] : ['--disable-extensions']),
        '--user-data-dir', user, '--extensions-dir', extensions],
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main() {
  for (const name of process.argv.slice(2)) await runSuite(name);
}
main().catch(e => { console.error(e); process.exit(1); });
