/** Turns a glob such as `**\/*.{test,spec}.?(c|m)[jt]s?(x)` into a pattern for paths with forward slashes. */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  const closers: string[] = [];
  const g = glob.replace(/^\.\//, '');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if ('?*+@!'.includes(c) && g[i + 1] === '(') { // extended glob
      if (c === '!') { const end = g.indexOf(')', i); out += `(?!(?:${g.slice(i + 2, end).split('|').map(x => globToRegExp(x).source.slice(1, -1)).join('|')}))[^/]*`; i = end; continue; }
      out += '(?:';
      closers.push(')' + (c === '@' ? '' : c));
      i++;
    } else if (c === '*') {
      if (g[i + 1] === '*') {
        const slash = g[i + 2] === '/';
        out += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { out += '(?:'; closers.push('}'); }
    else if (c === '}' && closers[closers.length - 1] === '}') { out += ')'; closers.pop(); }
    else if (c === ')' && closers.length && closers[closers.length - 1] !== '}') out += closers.pop()!;
    else if ((c === ',' && closers[closers.length - 1] === '}') || (c === '|' && closers.length)) out += '|';
    else if (c === '[') { const end = g.indexOf(']', i); if (end < 0) out += '\\['; else { out += g.slice(i, end + 1).replace('[!', '[^'); i = end; } }
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
