"""A pytest plugin that reports results to Testelligent and runs only the chosen tests."""
import pytest

from testelligent_report import cut, emit, relative, selected


def _identify(item):
    path = relative(getattr(item, "path", None) or item.fspath)
    classes = [n.name for n in item.listchain() if isinstance(n, pytest.Class)]
    name = getattr(item, "originalname", None) or item.name
    return path, classes, name


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config, items):
    wanted = selected()
    if wanted is None:
        return
    keep, drop = [], []
    for item in items:
        path, classes, name = _identify(item)
        (keep if "::".join([path] + classes + [name]) in wanted else drop).append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep


def pytest_collectreport(report):
    if report.failed:
        emit(error=cut(report.longrepr), path=relative(report.fspath) if report.fspath else "")


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    report = (yield).get_result()
    state = item.__dict__.setdefault("_testelligent", {"ms": 0.0, "outcome": None, "out": "", "err": ""})
    state["ms"] += report.duration * 1000
    if report.failed:
        state["outcome"] = "failed"
        if "message" not in state:
            state["message"] = call.excinfo.exconly() if call.excinfo else "Failed"
            if report.when != "call":
                state["message"] = "Error in %s: %s" % (report.when, state["message"])
            state["stack"] = report.longrepr
    elif report.skipped and state["outcome"] is None:
        state["outcome"] = "skipped"
        if hasattr(report, "wasxfail"):
            state["message"] = "Expected to fail. %s" % (report.wasxfail or "")
        elif isinstance(report.longrepr, tuple):
            state["message"] = report.longrepr[2].replace("Skipped: ", "", 1)
    elif report.when == "call" and state["outcome"] is None:
        state["outcome"] = "passed"
    if report.when != "teardown":
        return
    out = report.capstdout
    if getattr(report, "caplog", ""):
        out = (out + "\n" if out else "") + "Log:\n" + report.caplog
    path, classes, name = _identify(item)
    emit(
        path=path, classes=classes, name=name, case=item.name, outcome=state["outcome"] or "passed", ms=state["ms"],
        message=cut(state.get("message", "")), stack=cut(state.get("stack", "")), out=cut(out), err=cut(report.capstderr),
    )
