/** Builds `dotnet test --filter` expressions. */

export type Selector =
  | { kind: 'namespace'; namespace: string }
  | { kind: 'class'; className: string }
  | { kind: 'test'; className: string; method: string; parameterized?: boolean };

/** Escapes the characters VSTest treats as filter syntax. */
export function escapeFilterValue(value: string): string {
  return value.replace(/[\\()&|=!~]/g, c => '\\' + c);
}

function clauses(s: Selector): string[] {
  const e = escapeFilterValue;
  switch (s.kind) {
    case 'namespace': return [`FullyQualifiedName~${e(s.namespace + '.')}`];
    // `Ns.Outer.` does not match nested classes, which are reported as `Ns.Outer+Inner.Test`.
    case 'class': return [`FullyQualifiedName~${e(s.className + '.')}`];
    case 'test': {
      const fqn = `${s.className}.${s.method}`;
      // xUnit and MSTest name every case `Ns.Class.Method`; NUnit adds the arguments, `Ns.Class.Method(1,2)`.
      // NUnit's adapter cannot read an escaped `(` in a "contains" clause, so cases are matched by prefix,
      // which may also run a method whose name starts the same way.
      return s.parameterized ? [`FullyQualifiedName=${e(fqn)}`, `FullyQualifiedName~${e(fqn)}`] : [`FullyQualifiedName=${e(fqn)}`];
    }
  }
}

/** Longest filter we pass on the command line before falling back to whole classes. */
export const maxFilterLength = 7000;

/**
 * Turns selectors into one filter. Returns undefined when nothing needs filtering.
 * Very long filters are shortened by running whole classes instead of single tests.
 */
export function buildFilter(selectors: readonly Selector[], limit = maxFilterLength): string | undefined {
  if (!selectors.length) return undefined;
  let parts = [...new Set(selectors.flatMap(clauses))];
  let filter = parts.join('|');
  if (filter.length > limit) {
    const coarse: Selector[] = selectors.map(s => s.kind === 'test' ? { kind: 'class', className: s.className } : s);
    parts = [...new Set(coarse.flatMap(clauses))];
    filter = parts.join('|');
  }
  if (filter.length > limit) {
    const namespaces = new Set<string>();
    for (const s of selectors) {
      const name = s.kind === 'namespace' ? s.namespace : s.className.includes('.') ? s.className.slice(0, s.className.lastIndexOf('.')) : '';
      if (!name) return undefined; // global namespace: run the whole project
      namespaces.add(name);
    }
    filter = [...namespaces].map(n => `FullyQualifiedName~${escapeFilterValue(n + '.')}`).join('|');
    if (filter.length > limit) return undefined;
  }
  return filter;
}
