/** File locations in stack traces and messages, for links and inline failures. */

export interface StackLocation {
  file: string;
  /** One-based line number, as printed. */
  line: number;
}

/** File locations in a .NET stack trace: `at X.Y() in /path/File.cs:line 22`. */
export function stackLocations(stack: string): StackLocation[] {
  const found: StackLocation[] = [];
  for (const m of stack.matchAll(/\bin (.+?):line (\d+)/g)) found.push({ file: m[1].trim(), line: Number(m[2]) });
  return found;
}

/**
 * Splits a line of output into text and stack-frame links, so the panel can make `in File.cs:line 3` clickable.
 */
export function linkify(text: string): ({ text: string } | { text: string; file: string; line: number })[] {
  const parts: ({ text: string } | { text: string; file: string; line: number })[] = [];
  const re = /\bin (.+?):line (\d+)|((?:[A-Za-z]:)?[^\s():]*\.cs)\((\d+),\d+\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index!;
    if (start > last) parts.push({ text: text.slice(last, start) });
    if (m[1] !== undefined) {
      parts.push({ text: 'in ' });
      parts.push({ text: `${m[1]}:line ${m[2]}`, file: m[1].trim(), line: Number(m[2]) });
    } else {
      parts.push({ text: m[0], file: m[3], line: Number(m[4]) });
    }
    last = start + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
