// Reports Jest results to Testelligent.
const { emit, plain, relative } = require('./report.cjs');

const key = (file, r) => JSON.stringify([file, r.ancestorTitles, r.title]);

module.exports = class TestelligentReporter {
  onTestCaseResult(test, result) {
    this.sent = this.sent || new Set();
    this.sent.add(key(test.path, result));
    this.report(test.path, result);
  }

  onTestResult(test, result) {
    const file = relative(test.path);
    if (result.testExecError) emit({ path: file, error: plain(result.testExecError.stack || result.testExecError.message || result.failureMessage) });
    // Jest does not announce skipped tests one by one, and versions before 27 announce none.
    for (const r of result.testResults) if (!this.sent || !this.sent.has(key(test.path, r))) this.report(test.path, r);
    // Jest keeps console output per file; the origin tells which line printed it.
    for (const c of result.console || []) emit({ path: file, log: plain(c.message), origin: plain(c.origin), stderr: c.type === 'error' || c.type === 'warn' });
  }

  report(file, r) {
    const failed = r.status === 'failed';
    const text = plain((r.failureMessages || []).join('\n\n'));
    const at = text.search(/^\s+at /m);
    emit({
      path: relative(file), titles: [...r.ancestorTitles, r.title], line: r.location ? r.location.line : undefined,
      outcome: r.status === 'passed' ? 'passed' : failed ? 'failed' : 'skipped', ms: r.duration || 0,
      message: r.status === 'todo' ? 'Still to be written.' : failed ? (at < 0 ? text : text.slice(0, at)) : '', stack: failed && at >= 0 ? text.slice(at) : '',
    });
  }
};
