/** Reads Cucumber's message format (one JSON object per line), which Cucumber.js and Cucumber-JVM both write. */

import type { Outcome } from '../results';

export interface ScenarioResult {
  /** The feature file as Cucumber names it. */
  uri: string;
  /** One-based line of the scenario, or of the example row. */
  line: number;
  outcome: Outcome;
  ms: number;
  message: string;
  stack: string;
  /** The steps with their results, and what they logged. */
  out: string;
}

const millis = (t: any) => (t ? Number(t.seconds ?? 0) * 1000 + Number(t.nanos ?? 0) / 1e6 : 0);

interface Running { testCaseId: string; started: number; steps: Map<string, { status: string; message: string; stack: string }>; logs: string[] }

export class CucumberMessages {
  private readonly lines = new Map<string, number>();
  private readonly keywords = new Map<string, string>();
  private readonly pickles = new Map<string, any>();
  private readonly cases = new Map<string, any>();
  private readonly running = new Map<string, Running>();
  private readonly ran = new Set<string>();
  /** Errors outside any scenario, such as a feature file that does not parse. */
  readonly errors: string[] = [];

  /** Takes one message; returns a result when it completes a scenario. */
  add(m: any): ScenarioResult | undefined {
    if (m.gherkinDocument) this.document(m.gherkinDocument);
    else if (m.parseError) this.errors.push(`${m.parseError.source?.uri ?? ''}: ${m.parseError.message}`);
    else if (m.pickle) this.pickles.set(m.pickle.id, m.pickle);
    else if (m.testCase) this.cases.set(m.testCase.id, m.testCase);
    else if (m.testCaseStarted) this.running.set(m.testCaseStarted.id, { testCaseId: m.testCaseStarted.testCaseId, started: millis(m.testCaseStarted.timestamp), steps: new Map(), logs: [] });
    else if (m.attachment) {
      const a = m.attachment;
      if (/^text\//.test(a.mediaType ?? '') && a.contentEncoding !== 'BASE64') this.running.get(a.testCaseStartedId)?.logs.push(a.body);
    } else if (m.testStepFinished) {
      const r = m.testStepFinished.testStepResult;
      const text: string = r.exception?.stackTrace ?? r.message ?? '';
      const at = text.search(/^\s+at /m);
      this.running.get(m.testStepFinished.testCaseStartedId)?.steps.set(m.testStepFinished.testStepId, {
        status: r.status, message: (r.exception?.message ?? (at < 0 ? text : text.slice(0, at))).trim(), stack: at < 0 ? '' : text.slice(at).trimEnd(),
      });
    } else if (m.testCaseFinished) return this.finish(m.testCaseFinished);
    else if (m.testRunFinished?.message) this.errors.push(m.testRunFinished.message);
    return undefined;
  }

  /** Scenarios that were read but left out, for example by a tag setting. */
  leftOut(): { uri: string; line: number }[] {
    return [...this.pickles.values()].filter(p => !this.ran.has(p.id)).map(p => ({ uri: p.uri, line: this.lineOf(p) }));
  }

  private document(d: any): void {
    const children = (list: any[]) => {
      for (const c of list ?? []) {
        if (c.rule) children(c.rule.children);
        const s = c.scenario ?? c.background;
        if (!s) continue;
        this.lines.set(s.id, s.location.line);
        for (const step of s.steps ?? []) this.keywords.set(step.id, step.keyword.trim());
        for (const e of s.examples ?? []) for (const row of e.tableBody ?? []) this.lines.set(row.id, row.location.line);
      }
    };
    children(d.feature?.children);
  }

  /** The last node a pickle came from is the example row, for outlines. */
  private lineOf(pickle: any): number {
    return this.lines.get(pickle.astNodeIds[pickle.astNodeIds.length - 1]) ?? pickle.location?.line ?? 0;
  }

  private finish(f: any): ScenarioResult | undefined {
    const run = this.running.get(f.testCaseStartedId);
    this.running.delete(f.testCaseStartedId);
    const testCase = run && this.cases.get(run.testCaseId);
    const pickle = testCase && this.pickles.get(testCase.pickleId);
    if (!run || !pickle || f.willBeRetried) return undefined;
    this.ran.add(pickle.id);
    const result: ScenarioResult = { uri: pickle.uri, line: this.lineOf(pickle), outcome: 'passed', ms: millis(f.timestamp) - run.started, message: '', stack: '', out: '' };
    const said: string[] = [];
    for (const step of testCase.testSteps) {
      const r = run.steps.get(step.id);
      const p = pickle.steps.find((x: any) => x.id === step.pickleStepId);
      const label = p ? `${p.astNodeIds.map((id: string) => this.keywords.get(id)).find(Boolean) ?? ''} ${p.text}`.trim() : 'Hook';
      const status = (r?.status ?? 'UNKNOWN').toLowerCase();
      if (p || (status !== 'passed' && status !== 'skipped')) said.push(`${label} ... ${status}`);
      if (status === 'passed' || result.message || result.outcome === 'failed') continue;
      if (status === 'skipped') { if (result.outcome === 'passed') result.outcome = 'skipped'; continue; }
      result.outcome = 'failed';
      const reason = { undefined: 'No step definition matches.', ambiguous: r?.message || 'Several step definitions match.', pending: 'The step is still pending.' }[status] ?? r?.message ?? status;
      result.message = `${label}\n${reason}`;
      result.stack = r?.stack ?? '';
    }
    result.out = [said.join('\n'), run.logs.join('\n')].filter(Boolean).join('\n\n');
    return result;
  }
}
