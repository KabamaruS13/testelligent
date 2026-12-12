/** A minimal, forgiving XML reader: enough for TRX result files. */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return entities[e] ?? whole;
  });
}

/** Local name without a namespace prefix. */
const local = (name: string) => name.slice(name.indexOf(':') + 1);

export function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = source.length;
  while (i < n) {
    const lt = source.indexOf('<', i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i) stack[stack.length - 1].text += decodeEntities(source.slice(i, textEnd));
    if (lt < 0) break;
    i = lt;
    if (source.startsWith('<!--', i)) { const e = source.indexOf('-->', i); i = e < 0 ? n : e + 3; continue; }
    if (source.startsWith('<![CDATA[', i)) {
      const e = source.indexOf(']]>', i);
      stack[stack.length - 1].text += source.slice(i + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (source.startsWith('<?', i)) { const e = source.indexOf('?>', i); i = e < 0 ? n : e + 2; continue; }
    if (source.startsWith('<!', i)) { const e = source.indexOf('>', i); i = e < 0 ? n : e + 1; continue; }
    if (source[i + 1] === '/') {
      const e = source.indexOf('>', i);
      const name = local(source.slice(i + 2, e).trim());
      // Pop to the matching element; tolerate mismatches.
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // Start tag: name, attributes, optional self-close.
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(source[j])) j++;
    const el: XmlElement = { name: local(source.slice(i + 1, j)), attrs: {}, children: [], text: '' };
    const attrRe = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')|\s*(\/?)>/y;
    attrRe.lastIndex = j;
    let selfClosing = false;
    for (;;) {
      const m = attrRe.exec(source);
      if (!m) { // malformed: skip to '>'
        const e = source.indexOf('>', attrRe.lastIndex);
        attrRe.lastIndex = e < 0 ? n : e + 1;
        break;
      }
      if (m[1] !== undefined) el.attrs[local(m[1])] = decodeEntities(m[3] ?? m[4] ?? '');
      else { selfClosing = m[5] === '/'; break; }
    }
    i = attrRe.lastIndex;
    stack[stack.length - 1].children.push(el);
    if (!selfClosing) stack.push(el);
  }
  return root;
}

export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  return el?.children.find(c => c.name === name);
}

export function children(el: XmlElement | undefined, name: string): XmlElement[] {
  return el?.children.filter(c => c.name === name) ?? [];
}

/** Follows a path of child names. */
export function at(el: XmlElement | undefined, ...names: string[]): XmlElement | undefined {
  for (const n of names) el = child(el, n);
  return el;
}
