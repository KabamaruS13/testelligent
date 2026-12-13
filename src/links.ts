/** File locations in stack traces and messages, for links and inline failures. */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StackLocation {
  file: string;
  /** One-based line number, as printed. */
  line: number;
}

/** A piece of a line: plain, or a link to a file. */
export type LinkPart = { text: string } | { text: string; file: string; line: number };

/** Each pattern captures the text to link, the file in it and the line. */
const patterns = [
  // .NET: `at X.Y() in /p/My File.cs:line 22`
  /\bin (?<link>(?<file>.+?):line (?<line>\d+))/g,
  // Compilers and xUnit: `/p/C.cs(35,0)`
  /(?<link>(?<file>(?:[A-Za-z]:)?[^\s():]*\.cs)\((?<line>\d+),\d+\))/g,
  // Python: `File "/p/a b.py", line 3, in test_x`
  /\bFile (?<link>"(?<file>[^"]+)", line (?<line>\d+))/g,
  // JavaScript: `at f (/p/my dir/x.ts:3:5)`, `at file:///p/x.mjs:3:5`
  /(?<![^\s("'])(?<link>(?<file>(?:file:\/\/|[A-Za-z]:[\\/]|\/)[^():*?"<>|\n]+?\.[cm]?[jt]sx?):(?<line>\d+):\d+)/g,
  /(?<link>(?<file>[^\s:"'()<>]+\.[cm]?[jt]sx?):(?<line>\d+):\d+)/g,
  // Java and Kotlin, with the full path put in by the adapter; and compilers: `/p/A.java:[12,5]`, `file:///p/A.kt:12:5`, `/p/A.java:12: error`
  /(?<![^\s("'])(?<link>(?<file>(?:file:\/\/|[A-Za-z]:[\\/]|\/)[^()*?"<>|\n:]+?\.(?:java|kts?)):\[?(?<line>\d+)(?:[:,]\d+\]?)?)/g,
  // Swift: `at /p/A.swift:12:5`, and compilers
  /(?<![^\s("'])(?<link>(?<file>(?:[A-Za-z]:[\\/]|\/)[^()*?"<>|\n:]+?\.swift):(?<line>\d+)(?::\d+)?)/g,
  // Go: `at /p/a_test.go:12`, panics `\t/p/a_test.go:12 +0x34`, and compilers
  /(?<![^\s("'])(?<link>(?<file>(?:[A-Za-z]:[\\/]|\/)[^()*?"<>|\n:]+?\.go):(?<line>\d+)(?::\d+)?)/g,
  // pytest and behave: `tests/test_a.py:13: AssertionError`, `features/a.feature:15`
  /(?<link>(?<file>(?:[A-Za-z]:[\\/])?[^\s:"'()<>]+\.(?:py|feature)):(?<line>\d+))(?!\d)/g,
];

function fileFromUrl(url: string): string {
  try { return fileURLToPath(url); } catch { return url; }
}

/**
 * Splits a line of output into text and links. Relative paths start at `baseDir`;
 * without it, only .NET's way of writing locations may be relative.
 */
export function linkify(text: string, baseDir?: string): LinkPart[] {
  const found: { start: number; link: string; file: string; line: number }[] = [];
  for (const p of patterns) {
    for (const m of text.matchAll(p)) {
      const { link, file, line } = m.groups!;
      const start = m.index + m[0].indexOf(link);
      if (found.some(f => start < f.start + f.link.length && f.start < start + link.length)) continue;
      const plain = file.startsWith('file://') ? fileFromUrl(file) : file.trim();
      found.push({ start, link, file: baseDir && !path.isAbsolute(plain) ? path.resolve(baseDir, plain) : plain, line: Number(line) });
    }
  }
  const parts: LinkPart[] = [];
  let last = 0;
  for (const f of found.sort((a, b) => a.start - b.start)) {
    if (f.start > last) parts.push({ text: text.slice(last, f.start) });
    parts.push({ text: f.link, file: f.file, line: f.line });
    last = f.start + f.link.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Every file location in a stack trace, in order. */
export function stackLocations(stack: string, baseDir?: string): StackLocation[] {
  return stack.split('\n').flatMap(l => linkify(l, baseDir)).flatMap(p => 'file' in p ? [{ file: p.file, line: p.line }] : []);
}
