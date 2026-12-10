// Reports Playwright Test results to Testelligent.
const { emit, parts, plain, relative } = require('./report.cjs');

const text = chunks => plain((chunks || []).map(c => (Buffer.isBuffer(c) ? c.toString('utf8') : c)).join(''));

module.exports = class TestelligentReporter {
  printsToStdio() { return false; }

  onBegin(config) { this.several = config.projects.length > 1; }

  onTestEnd(test, result) {
    const ok = result.status === test.expectedStatus;
    // Only the last try counts.
    if (!ok && result.status !== 'skipped' && result.status !== 'interrupted' && result.retry < test.retries) return;
    const [, project, , ...titles] = test.titlePath();
    const errors = (result.errors || []).map(parts);
    const files = (result.attachments || []).filter(a => a.path).map(a => `${a.name}: ${a.path}`);
    emit({
      path: relative(test.location.file), titles, line: test.location.line, project: this.several ? project : undefined, ms: result.duration,
      outcome: result.status === 'skipped' ? 'skipped' : ok ? 'passed' : 'failed',
      message: errors.map(e => e.message).join('\n\n') || (ok || result.status === 'skipped' ? '' : result.status === 'passed' ? 'Passed, but was expected to fail.' : `The test ${result.status}.`),
      stack: errors.map(e => e.stack).filter(Boolean).join('\n\n'), out: text(result.stdout) + (files.length ? `\nAttachments:\n${files.join('\n')}` : ''), err: text(result.stderr),
    });
  }

  onError(error) {
    emit({ path: error.location ? relative(error.location.file) : '', error: plain(error.stack || error.message || error.value) });
  }
};
