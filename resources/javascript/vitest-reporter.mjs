// Reports Vitest results to Testelligent.
import report from './report.cjs';

const { emit, parts, plain, relative } = report;

const outcomeOf = state => (state === 'passed' || state === 'pass' ? 'passed' : state === 'failed' || state === 'fail' ? 'failed' : 'skipped');

export default class TestelligentReporter {
  logs = new Map();
  live = false;

  onUserConsoleLog(log) {
    if (!log.taskId) return;
    const kept = this.logs.get(log.taskId) ?? { out: '', err: '' };
    if (log.type === 'stderr') kept.err += log.content; else kept.out += log.content;
    this.logs.set(log.taskId, kept);
  }

  // Vitest 3 and later.
  onTestCaseResult(test) {
    this.live = true;
    const titles = [];
    for (let t = test; t && t.type !== 'module'; t = t.parent) titles.unshift(t.name);
    const result = test.result();
    this.report(test.module.moduleId, titles, test.location?.line, test.id, result.state, test.diagnostic()?.duration, result.errors);
  }

  onTestModuleEnd(module) {
    const errors = module.errors?.() ?? [];
    if (errors.length) this.broken(module.moduleId, errors);
  }

  // Vitest 1 and 2.
  onFinished(files) {
    if (this.live) return;
    const visit = (file, task, titles) => {
      if (task.type === 'suite') { for (const t of task.tasks) visit(file, t, [...titles, task.name]); return; }
      this.report(file.filepath, [...titles, task.name], task.location?.line, task.id, task.result?.state ?? task.mode, task.result?.duration, task.result?.errors);
    };
    for (const file of files ?? []) {
      if (!file.tasks.length && file.result?.errors?.length) this.broken(file.filepath, file.result.errors);
      for (const t of file.tasks) visit(file, t, []);
    }
  }

  broken(file, errors) {
    emit({ path: relative(file), error: errors.map(e => plain(e.stack || e.message)).join('\n\n') });
  }

  report(file, titles, line, id, state, ms, errors) {
    const all = (errors ?? []).map(parts);
    const diff = (errors ?? []).map(e => plain(e.diff)).filter(Boolean);
    const logs = this.logs.get(id);
    emit({
      path: relative(file), titles, line, outcome: outcomeOf(state), ms: ms ?? 0,
      message: [...all.map(e => e.message), ...diff].join('\n\n'), stack: all.map(e => e.stack).filter(Boolean).join('\n\n'), out: plain(logs?.out), err: plain(logs?.err),
    });
  }
}
