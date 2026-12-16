/** Why projects and files count as tests, for people to read. Plain TypeScript. */

import * as path from 'node:path';
import type { Settings } from './adapter';

/** Where a rule comes from. */
export type RuleSource =
  /** The user's own project files. */
  | { kind: 'config'; label: string; file?: string }
  /** What the language's tool does when nothing else is set. */
  | { kind: 'default'; label: string }
  /** A `testelligent.…` setting; `setting` leaves out the prefix. */
  | { kind: 'setting'; label: string; setting: string };

export interface Rule { name: string; values: string[]; source: RuleSource }

/** One thing a file must pass to be read for tests. */
export interface Check {
  ok: boolean;
  text: string;
  /** What to do about it, when it fails. */
  hint?: string;
  /** The file that decides it. */
  file?: string;
}

/** The checks in the order discovery makes them, up to the first that fails. */
export class Checks {
  readonly list: Check[] = [];
  /** The path of the project that reads the file, once every check passed. */
  project?: string;

  yes(text: string, file?: string): true { this.list.push({ ok: true, text, ...(file ? { file } : {}) }); return true; }
  no(text: string, hint?: string, file?: string): false { this.list.push({ ok: false, text, ...(hint ? { hint } : {}), ...(file ? { file } : {}) }); return false; }
  get passed(): boolean { return this.list.length > 0 && this.list.every(c => c.ok); }
}

export const config = (file: string, label = path.basename(file)): RuleSource => ({ kind: 'config', label, file });
export const byDefault = (tool: string): RuleSource => ({ kind: 'default', label: `${tool}'s default` });
export const setting = (key: string): RuleSource => ({ kind: 'setting', label: `testelligent.${key}`, setting: key });

/** Extra arguments from the settings, which can change what a run takes. */
export function argumentRules(settings: Settings, key: string, part?: string): Rule[] {
  const all = settings<unknown>(key, undefined);
  const list = part === undefined ? all : (all as Record<string, unknown> | undefined)?.[part];
  const values = Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : [];
  return values.length ? [{ name: 'Extra arguments for runs', values, source: setting(key) }] : [];
}

/** A list for a sentence, cut short when it is long. */
export const listed = (values: readonly string[], max = 4) => values.slice(0, max).join(', ') + (values.length > max ? ` and ${values.length - max} more` : '');

/** A path for people: relative to a folder, with `.` for the folder itself. */
export const relativeTo = (dir: string, file: string) => path.relative(dir, file).split(path.sep).join('/') || '.';
