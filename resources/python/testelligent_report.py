"""Writes one JSON object per line to the file Testelligent reads while tests run."""
import json
import os

LIMIT = 40000

_root = os.path.realpath(os.environ.get("TESTELLIGENT_ROOT", os.getcwd()))


def relative(path):
    """The path within the project, with forward slashes, as Testelligent names files."""
    return os.path.relpath(os.path.realpath(str(path)), _root).replace(os.sep, "/")


def cut(text):
    text = "" if text is None else str(text)
    return text if len(text) <= LIMIT else text[:LIMIT] + "\n..."


def emit(**event):
    target = os.environ.get("TESTELLIGENT_REPORT")
    if not target:
        return
    line = json.dumps(event, ensure_ascii=True) + "\n"
    # One write in append mode, so parallel workers do not mix their lines.
    with open(target, "a", encoding="ascii") as f:
        f.write(line)


def selected():
    """The chosen test ids, or None to run everything."""
    source = os.environ.get("TESTELLIGENT_SELECT")
    if not source:
        return None
    with open(source, encoding="utf-8") as f:
        return set(json.load(f))
