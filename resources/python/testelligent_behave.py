"""A behave formatter that reports scenarios to Testelligent by file and line."""
import traceback

from behave.formatter.base import Formatter

from testelligent_report import cut, emit, relative


class TestelligentFormatter(Formatter):
    name = "testelligent"
    description = "Reports to Testelligent"

    def __init__(self, stream_opener, config):
        super().__init__(stream_opener, config)
        self.current = None

    def scenario(self, scenario):
        self.finish()
        self.current = scenario

    def eof(self):
        self.finish()

    def finish(self):
        s, self.current = self.current, None
        if s is None:
            return
        status = s.status.name
        outcome = "passed" if status == "passed" else "skipped" if status in ("skipped", "untested") else "failed"
        steps, message, stack = [], "", ""
        for step in s.all_steps:
            state = step.status.name
            steps.append("%s %s ... %s" % (step.keyword, step.name, state))
            if state in ("passed", "skipped", "untested") or message:
                continue
            problem = step.error_message or ("No step definition matches." if state.startswith("undefined") else state)
            message = "%s %s\n%s" % (step.keyword, step.name, problem)
            error = getattr(step, "exception", None)
            if error is not None:
                stack = "".join(traceback.format_exception(type(error), error, getattr(step, "exc_traceback", None) or error.__traceback__))
        if outcome == "failed" and not message:
            message = getattr(s, "error_message", None) or "The scenario failed outside its steps (%s)." % status
        captured = getattr(s, "captured", None)
        printed = getattr(captured, "stdout", "") or ""
        emit(
            path=relative(s.location.filename), line=s.location.line, name=s.name, outcome=outcome, ms=(s.duration or 0) * 1000,
            message=cut(message), stack=cut(stack), out=cut("\n".join(steps) + ("\n\n" + printed if printed else "")), err="",
        )
