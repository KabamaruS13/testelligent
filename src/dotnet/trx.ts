import { at, child, children, parseXml, type XmlElement } from './xml';

export type Outcome = 'passed' | 'failed' | 'skipped';

export interface TrxResult {
  /** Fully qualified class name, `Ns.Outer+Inner`. */
  className: string;
  /** Method name without arguments. */
  method: string;
  /** What the adapter calls this result, e.g. `AddsMany(a: 1, b: 2, sum: 3)`, shortened to start after the class name. */
  displayName: string;
  outcome: Outcome;
  durationMs: number;
  message?: string;
  stackTrace?: string;
  stdout?: string;
  stderr?: string;
}

export interface TrxRun {
  results: TrxResult[];
  /** Run-level messages: adapter warnings and errors, output outside any test. */
  messages: string[];
}

/** `00:00:01.2345678` to milliseconds. */
export function parseDuration(s: string | undefined): number {
  const m = /^(?:(\d+)\.)?(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(s?.trim() ?? '');
  if (!m) return 0;
  const [, days, h, min, sec] = m;
  return ((Number(days ?? 0) * 24 + Number(h)) * 60 + Number(min)) * 60_000 + Number(sec) * 1000;
}

export function mapOutcome(outcome: string | undefined): Outcome {
  switch ((outcome ?? '').toLowerCase()) {
    case 'passed': case 'passedbutrunaborted': case 'warning': case 'completed': return 'passed';
    case 'notexecuted': case 'inconclusive': case 'notrunnable': case 'disconnected': case 'pending': case 'inprogress': return 'skipped';
    default: return 'failed'; // failed, error, timeout, aborted
  }
}

/** The method name an adapter reports, without arguments or generic suffix. */
export function methodOf(name: string): string {
  const cut = name.search(/[(<]/);
  return (cut < 0 ? name : name.slice(0, cut)).trim();
}

const text = (el: XmlElement | undefined) => {
  const t = el?.text.replace(/\r\n/g, '\n');
  return t && t.trim() ? t.replace(/\s+$/, '') : undefined;
};

export function parseTrx(xml: string): TrxRun {
  const doc = parseXml(xml);
  const run = child(doc, 'TestRun');
  const definitions = new Map<string, { className: string; method: string; name: string }>();
  for (const ut of children(child(run, 'TestDefinitions'), 'UnitTest')) {
    const tm = child(ut, 'TestMethod');
    if (!tm) continue;
    definitions.set(ut.attrs.id, { className: tm.attrs.className ?? '', method: tm.attrs.name ?? '', name: ut.attrs.name ?? '' });
  }
  const results: TrxResult[] = [];
  const visit = (r: XmlElement, parentDef?: { className: string; method: string }) => {
    const def = definitions.get(r.attrs.testId) ?? parentDef;
    const inner = children(child(r, 'InnerResults'), 'UnitTestResult');
    if (inner.length) { // a data-driven parent: report its rows instead
      for (const c of inner) visit(c, def);
      return;
    }
    if (!def) return;
    let className = def.className;
    // Some adapters put the full name in className (with a trailing method), or omit the namespace.
    const testName = r.attrs.testName ?? def.method;
    let display = testName;
    if (display.startsWith(className + '.')) display = display.slice(className.length + 1);
    const method = methodOf(def.method) || methodOf(display);
    if (className.endsWith('.' + method)) className = className.slice(0, -method.length - 1);
    const output = child(r, 'Output');
    const error = child(output, 'ErrorInfo');
    results.push({
      className,
      method,
      displayName: display,
      outcome: mapOutcome(r.attrs.outcome),
      durationMs: parseDuration(r.attrs.duration),
      message: text(child(error, 'Message')),
      stackTrace: text(child(error, 'StackTrace')),
      stdout: text(child(output, 'StdOut')),
      stderr: text(child(output, 'StdErr')),
    });
  };
  for (const r of children(child(run, 'Results'), 'UnitTestResult')) visit(r);
  const messages: string[] = [];
  const summary = child(run, 'ResultSummary');
  const runOut = text(at(summary, 'Output', 'StdOut'));
  if (runOut) messages.push(runOut);
  for (const info of children(child(summary, 'RunInfos'), 'RunInfo')) {
    const t = text(child(info, 'Text'));
    if (t) messages.push(`${info.attrs.outcome ?? 'Info'}: ${t}`);
  }
  return { results, messages };
}
