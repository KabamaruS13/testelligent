import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ListOptions {
  /** Folder names to leave out. Folders starting with a dot always are. */
  skip: ReadonlySet<string>;
  /** Project folders; those below `root` are left out, as they belong to another project. */
  nested?: readonly string[];
}

/** Every file under a folder whose name passes the test, sorted by path. Unreadable folders are skipped. */
export function listFiles(root: string, wanted: (name: string) => boolean, o: ListOptions): string[] {
  const start = path.resolve(root);
  const others = new Set((o.nested ?? []).map(d => path.resolve(d)).filter(d => d !== start));
  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!o.skip.has(e.name) && !e.name.startsWith('.') && !others.has(full)) walk(full);
      } else if (e.isFile() && wanted(e.name)) {
        files.push(full);
      }
    }
  };
  walk(start);
  return files.sort();
}

/** The projects that own a file: those in the closest folder above it. Several can share a folder. */
export function owningProjects<T extends { dir: string }>(file: string, projects: readonly T[]): T[] {
  const above = projects.filter(p => {
    const rel = path.relative(p.dir, file);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  const longest = Math.max(0, ...above.map(p => p.dir.length));
  return above.filter(p => p.dir.length === longest);
}
