"""Runs unittest test files and reports results to Testelligent.

Usage: testelligent_unittest.py FILE... (paths relative to the current folder)
"""
import importlib
import io
import os
import sys
import time
import traceback
import unittest

from testelligent_report import cut, emit, relative, selected


class Tee(io.TextIOBase):
    """Keeps what a test prints while still showing it."""

    def __init__(self, real):
        self.real, self.kept = real, io.StringIO()

    def write(self, text):
        self.kept.write(text)
        return self.real.write(text)

    def flush(self):
        self.real.flush()

    def fileno(self):
        return self.real.fileno()


class Result(unittest.TestResult):
    def __init__(self, paths):
        super().__init__()
        self.paths = paths
        self.reported = set()

    def startTest(self, test):
        super().startTest(test)
        self.began, self.cases, self.final = time.perf_counter(), [], None
        self.real = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = Tee(sys.stdout), Tee(sys.stderr)

    def stopTest(self, test):
        out, err = sys.stdout.kept.getvalue(), sys.stderr.kept.getvalue()
        sys.stdout, sys.stderr = self.real
        ms = (time.perf_counter() - self.began) * 1000
        rows = self.cases or [(None,) + (self.final or ("passed", "", ""))]
        if self.cases and self.final and self.final[0] == "failed":
            rows = rows + [(None,) + self.final]
        for i, (case, outcome, message, stack) in enumerate(rows):
            self.report(test, outcome, message, stack, case, ms if i == 0 else 0, out if i == 0 else "", err if i == 0 else "")
        super().stopTest(test)

    def report(self, test, outcome, message="", stack="", case=None, ms=0, out="", err=""):
        self.reported.add(id(test))
        name = test._testMethodName
        emit(
            path=self.paths[id(test)], classes=type(test).__qualname__.split("."), name=name, case="%s %s" % (name, case) if case else name,
            outcome=outcome, ms=ms, message=cut(message), stack=cut(stack), out=cut(out), err=cut(err),
        )
        print("%s %s" % (outcome.upper(), test.id()), flush=True)

    def failure(self, err):
        kind, value, _ = err
        return "failed", "".join(traceback.format_exception_only(kind, value)).strip(), "".join(traceback.format_exception(*err))

    def addFailure(self, test, err):
        super().addFailure(test, err)
        self.addProblem(test, err)

    def addError(self, test, err):
        super().addError(test, err)
        self.addProblem(test, err)

    def addProblem(self, test, err):
        if id(test) in self.paths:
            self.final = self.failure(err)
            return
        outcome, message, stack = self.failure(err)
        self.spread(test, outcome, "%s: %s" % (test.id(), message), stack)

    def spread(self, holder, outcome, message, stack=""):
        """setUpClass, setUpModule and the like: give every test they kept from running the same result."""
        where = holder.id()
        for t in self.tests:
            full = "%s.%s" % (type(t).__module__, type(t).__qualname__)
            if id(t) not in self.reported and (full in where or "(%s)" % type(t).__module__ in where):
                self.report(t, outcome, message, stack)

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        if id(test) not in self.paths:
            self.spread(test, "skipped", reason)
        elif self.final is None:
            self.final = ("skipped", reason, "")

    def addExpectedFailure(self, test, err):
        super().addExpectedFailure(test, err)
        self.final = ("passed", "Failed, as expected.", "")

    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test)
        self.final = ("failed", "Passed, but was expected to fail.", "")

    def addSubTest(self, test, subtest, err):
        super().addSubTest(test, subtest, err)
        outcome = self.failure(err) if err else ("passed", "", "")
        self.cases.append((subtest._subDescription(),) + outcome)


def load(file, root):
    """Imports a test file the way unittest's own discovery would: as part of its packages."""
    full = os.path.join(root, file)
    top = os.path.dirname(full)
    while top != root and os.path.exists(os.path.join(top, "__init__.py")):
        top = os.path.dirname(top)
    if top not in sys.path:
        sys.path.insert(0, top)
    name = os.path.splitext(os.path.relpath(full, top))[0].replace(os.sep, ".")
    known = sys.modules.get(name)
    if known is not None and os.path.realpath(getattr(known, "__file__", None) or "") != os.path.realpath(full):
        del sys.modules[name]
    return unittest.defaultTestLoader.loadTestsFromModule(importlib.import_module(name))


def flatten(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from flatten(t)
        else:
            yield t


def main():
    root = os.getcwd()
    # The folder of this script comes first in sys.path; the project must win.
    sys.path.insert(0, root)
    wanted, paths, tests = selected(), {}, []
    for file in sys.argv[1:]:
        path = relative(file)
        try:
            found = list(flatten(load(file, root)))
        except unittest.SkipTest as e:
            emit(error="Skipped: %s" % e, path=path, skipped=True)
            continue
        except BaseException:
            emit(error=cut(traceback.format_exc()), path=path)
            traceback.print_exc()
            continue
        for t in found:
            key = "::".join([path] + type(t).__qualname__.split(".") + [getattr(t, "_testMethodName", "")])
            if wanted is None or key in wanted:
                paths[id(t)] = path
                tests.append(t)
    result = Result(paths)
    result.tests = tests
    unittest.TestSuite(tests).run(result)
    sys.exit(0 if result.wasSuccessful() else 1)


if __name__ == "__main__":
    main()
