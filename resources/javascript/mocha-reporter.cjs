// Reports Mocha results to Testelligent, and prints Mocha's usual output.
const { createRequire } = require('node:module');
const path = require('node:path');
const { emit, parts, plain, relative } = require('./report.cjs');

// The project's own Mocha, not one beside this file.
const Mocha = createRequire(path.join(process.cwd(), 'package.json'))('mocha');

const show = v => { try { return typeof v === 'string' ? v : JSON.stringify(v); } catch { return String(v); } };

module.exports = class TestelligentReporter extends Mocha.reporters.Spec {
  constructor(runner, options) {
    super(runner, options);
    let out = '';
    let err = '';
    let stop = () => {};
    const start = () => {
      stop();
      out = err = '';
      const kept = { out: process.stdout.write, err: process.stderr.write };
      process.stdout.write = function (chunk, ...rest) { out += chunk; return kept.out.call(this, chunk, ...rest); };
      process.stderr.write = function (chunk, ...rest) { err += chunk; return kept.err.call(this, chunk, ...rest); };
      stop = () => { process.stdout.write = kept.out; process.stderr.write = kept.err; stop = () => {}; };
    };
    const report = (test, outcome, error) => {
      stop();
      const e = error ? parts(error) : { message: '', stack: '' };
      const diff = error && error.showDiff !== false && error.expected !== undefined && error.actual !== undefined && !/expected|actual/i.test(e.message)
        ? `\nExpected: ${show(error.expected)}\nActual: ${show(error.actual)}` : '';
      emit({ path: relative(test.file || ''), titles: test.titlePath(), outcome, ms: test.duration || 0, message: e.message + diff, stack: e.stack, out: plain(out), err: plain(err) });
      out = err = '';
    };
    // First in line, so that the usual reporter's own lines are not taken for the test's output.
    runner.prependListener('pass', t => report(t, 'passed'));
    runner.prependListener('pending', t => report(t, 'skipped'));
    runner.prependListener('fail', (t, error) => {
      if (t.type !== 'hook') { report(t, 'failed', error); return; }
      const problem = { message: `${t.title}: ${error && error.message}`, stack: error && error.stack, showDiff: false };
      const stuck = t.ctx && t.ctx.currentTest ? [t.ctx.currentTest] : [];
      // A hook that runs before tests failed: the rest of its suite will not run.
      const visit = suite => { for (const x of suite.tests) if (!x.state && !x.isPending() && !stuck.includes(x)) stuck.push(x); suite.suites.forEach(visit); };
      if (/^"before/.test(t.title)) visit(t.parent);
      for (const x of stuck) report(x, 'failed', problem);
    });
    runner.on('test', start);
  }
};
