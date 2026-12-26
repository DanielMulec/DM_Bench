#!/usr/bin/env python3
"""The commit-msg hook's check: a commit's message names its ticket and writes "vertical
slice" in full.

A message names its ticket with `#<number>` or a line `No ticket: <why>`. "Slice" without
"vertical" is found by the same pattern as scripts/check-records.py, which this check loads.
The message is read as Git keeps it: without Git's comment lines and without what follows
the scissors line. Exits 1 when it finds something.

Usage: scripts/check-commit-message.py MESSAGE_FILE
"""
import importlib.util
import pathlib
import re
import subprocess
import sys

# Loading the records' check would leave its bytecode in the checkout.
sys.dont_write_bytecode = True

SCRIPTS = pathlib.Path(__file__).resolve().parent
# The line above which Git keeps a message, after the comment string and a space.
SCISSORS = "------------------------ >8 ------------------------"
TICKET = re.compile(r"(?<![\w&])#\d+\b")
NO_TICKET = re.compile(r"^No ticket: \S", re.MULTILINE)


def records_check():
    spec = importlib.util.spec_from_file_location("check_records", SCRIPTS / "check-records.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def comment_string():
    """Git's comment string: core.commentString, or its older name core.commentChar."""
    for key in ("core.commentString", "core.commentChar"):
        configured = subprocess.run(
            ["git", "config", "--get", key], capture_output=True, text=True
        ).stdout.rstrip("\n")
        if configured and configured != "auto":
            return configured
    return "#"


def as_git_keeps_it(message, comment):
    """The message without the scissors line and what follows it, and without comment lines."""
    kept = []
    for line in message.splitlines():
        if line == f"{comment} {SCISSORS}":
            break
        if not line.startswith(comment):
            kept.append(line)
    return "\n".join(kept)


def problems_of(message):
    problems = []
    if not TICKET.search(message) and not NO_TICKET.search(message):
        problems.append(
            "the message names no ticket: write the ticket's #<number>, or a line `No ticket: <why>`"
        )
    problems += records_check().slice_problems("the message", message)
    return problems


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: scripts/check-commit-message.py MESSAGE_FILE")
    message = as_git_keeps_it(pathlib.Path(sys.argv[1]).read_text(), comment_string())
    problems = problems_of(message)
    for problem in problems:
        print(f"- {problem}", file=sys.stderr)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
