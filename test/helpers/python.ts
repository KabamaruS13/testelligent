import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const fixtures = path.resolve(__dirname, '../../../test/fixtures');

/** A virtual environment with pytest, pytest-bdd and behave, made on first use in test/fixtures/.venv. Set TESTELLIGENT_PYTHON to use another. */
export function testPython(): string {
  if (process.env.TESTELLIGENT_PYTHON) return process.env.TESTELLIGENT_PYTHON;
  const dir = path.join(fixtures, '.venv');
  const python = path.join(dir, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
  const requirements = path.join(fixtures, 'python-requirements.txt');
  const done = path.join(dir, 'testelligent-requirements.txt');
  const wanted = fs.readFileSync(requirements, 'utf8');
  if (fs.existsSync(python) && fs.existsSync(done) && fs.readFileSync(done, 'utf8') === wanted) return python;
  const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: 'pipe' });
  try {
    run('uv', 'venv', '--clear', dir);
    run('uv', 'pip', 'install', '--python', python, '-r', requirements);
  } catch {
    run(process.platform === 'win32' ? 'python' : 'python3', '-m', 'venv', '--clear', dir);
    run(python, '-m', 'pip', 'install', '-q', '-r', requirements);
  }
  fs.writeFileSync(done, wanted);
  return python;
}
