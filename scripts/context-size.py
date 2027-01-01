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


def tokens_of(line):
    """The size of the context after this entry, or 0 where the entry does not tell it."""
    try:
        entry = json.loads(line)
    except ValueError:
        return 0  # Pi is still writing the line.
    message = entry.get("message") or {}
    if message.get("role") != "assistant" or message.get("stopReason") in ("aborted", "error"):
        return 0
    usage = message.get("usage") or {}
    parts = ("input", "output", "cacheRead", "cacheWrite")
    return usage.get("totalTokens") or sum(usage.get(part) or 0 for part in parts)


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
    tokens = 0
    try:
        with path.open(encoding="utf-8", errors="replace") as lines:
            for line in lines:
                tokens = tokens_of(line) or tokens
    except OSError as error:
        sys.exit(f"cannot read {path}: {error.strerror}")
    print(tokens if args.raw else f"{tokens:,} tokens")


if __name__ == "__main__":
    main()
