import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The JavaScript samples with their packages installed, on first use. Browsers are not needed. */
export function javascriptSamples(): string {
  const dir = path.resolve(__dirname, '../../../test/fixtures/JavaScript');
  const installed = path.join(dir, 'node_modules', '.package-lock.json');
  const lock = path.join(dir, 'package-lock.json');
  if (!fs.existsSync(installed) || fs.statSync(installed).mtimeMs < fs.statSync(lock).mtimeMs) {
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'pipe', env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }, shell: process.platform === 'win32' });
    fs.utimesSync(installed, new Date(), new Date());
  }
  return dir;
}
