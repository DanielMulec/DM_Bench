#!/usr/bin/env python3
"""How many tokens the context of a Pi session holds, as its newest answer reported them.

Pi writes the usage on each assistant message of the session's JSONL file. An answer that failed or
was cut off carries none to go by, and the usage of other entries, such as a cache warming, is not
the context's. After a compaction the size from before it stands until the next answer.

Usage: scripts/context-size.py [--raw] [SESSION_FILE | --session-dir DIR]
       Without either it reads $PI_SESSION_FILE; of a folder it takes the newest session.
       --raw prints the number alone.
"""
import argparse
import json
import os
import pathlib
import sys


def newest_session(folder):
    sessions = sorted(folder.glob("*.jsonl"), key=lambda path: path.stat().st_mtime_ns)
    if not sessions:
        sys.exit(f"no session file in {folder}")
    return sessions[-1]


def session_file(args):
    if args.session_dir is not None:
        return newest_session(args.session_dir)
    path = args.session_file or os.environ.get("PI_SESSION_FILE")
    if not path:
        sys.exit("name a session file or --session-dir: PI_SESSION_FILE is not set")
    return pathlib.Path(path)


def an_object(value, what):
    if not isinstance(value, dict):
        raise ValueError(f"{what} is no JSON object")
    return value


def a_count(usage, field):
    count = usage[field]
    if type(count) is not int or count < 0:
        raise ValueError(f"{field} is no count of tokens")
    return count


def decoded(line):
    """The line as JSON, without the `NaN` and `Infinity` that Python takes beside it."""

    def refuse(constant):
        raise ValueError(f"{constant} is no JSON")

    return json.loads(line, parse_constant=refuse)


def is_json(line):
    try:
        decoded(line)
    except ValueError:
        return False
    return True


def tokens_of(line):
    """The size of the context after this entry, or None where the entry does not tell it.

    Raises ValueError for a line that is no entry of a Pi session.
    """
    entry = an_object(decoded(line), "the entry")
    if entry.get("type") != "message":
        return None
    message = an_object(entry.get("message"), "its message")
    if message.get("role") != "assistant" or message.get("stopReason") in ("aborted", "error"):
        return None
    if "usage" not in message:
        return None
    usage = an_object(message["usage"], "its usage")
    if "totalTokens" in usage:
        return a_count(usage, "totalTokens")
    parts = [part for part in ("input", "output", "cacheRead", "cacheWrite") if part in usage]
    return sum(a_count(usage, part) for part in parts) if parts else None


def context_size(path):
    """What the newest answer of the session tells, or 0 before the first."""
    size = 0
    with path.open("rb") as lines:
        for number, line in enumerate(lines, 1):
            try:
                told = tokens_of(line)
            except ValueError as error:
                # Pi ends each entry with a line break, so one without it is still being written.
                if not line.endswith(b"\n") and not is_json(line):
                    break
                sys.exit(f"{path}:{number}: {error}")
            size = size if told is None else told
    return size


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False
    )
    parser.add_argument("--raw", action="store_true")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("session_file", nargs="?", metavar="SESSION_FILE")
    source.add_argument("--session-dir", type=pathlib.Path)
    args = parser.parse_args()
    path = session_file(args)
    try:
        tokens = context_size(path)
    except OSError as error:
        sys.exit(f"cannot read {path}: {error.strerror}")
    print(tokens if args.raw else f"{tokens:,} tokens")


if __name__ == "__main__":
    main()
