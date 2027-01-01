#!/usr/bin/env python3
"""The files of a review round: what the `reviewer` agent reads, as it has no shell of its own,
and its reports, word for word.

`prepare` writes into --out the diff of --head since it left --base, its commits, and, where
named, the ticket or scope and the list of smells. `save` joins the reports that the reviewers'
runs left in Pi's `subagent-artifacts` folder into one file: those of the runs named, in that
order, or at most the --latest N newest, two unless told. Both print each file's path and size, and write nothing when anything is
missing.

Usage: scripts/review-round.py prepare --out DIR --base REF [--head REF]
         [--ticket NUMBER | --ticket-file FILE | --scope-file FILE] [--smells FILE] [--allow-empty]
       scripts/review-round.py save --out FILE [--artifacts-dir DIR | --session-dir DIR]
         [--run-id ID ... | --latest N] [--title HEADING]
       Without a folder, `save` takes the one beside $PI_SESSION_FILE.
"""
import argparse
import os
import pathlib
import re
import subprocess
import sys
import tempfile

COMMAND_TIMEOUT_SECONDS = 60
# A reviewer's report, `<run id>_reviewer_output.md`; some runs number their child, `_reviewer_0_`.
REPORT = re.compile(r"(?P<run>[^_]+)_reviewer(_\d+)?_output\.md")
TICKET_AS_MARKDOWN = (
    '"# \\(.title)\\n\\n\\(.body)\\n", '
    '(.comments[] | "\\n## Comment by \\(.author.login), \\(.createdAt)\\n\\n\\(.body)\\n")'
)


def output_of(*command):
    """What the command prints, as UTF-8; ends this script with its error when it fails."""
    try:
        run = subprocess.run(command, capture_output=True, timeout=COMMAND_TIMEOUT_SECONDS)
    except FileNotFoundError:
        sys.exit(f"{command[0]} is not installed")
    except subprocess.TimeoutExpired:
        sys.exit(f"gave up after {COMMAND_TIMEOUT_SECONDS} s: {' '.join(command)}")
    if run.returncode != 0:
        sys.exit(f"{' '.join(command)}\n{run.stderr.decode(errors='replace').strip()}")
    return run.stdout.decode(errors="replace").encode()


def commit_of(ref):
    return output_of("git", "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}").decode().strip()


def content_of(path):
    try:
        content = path.read_bytes()
    except OSError as error:
        sys.exit(f"cannot read {path}: {error.strerror}")
    if not content.strip():
        sys.exit(f"{path} is empty")
    return content


def publish(folder, files):
    """Writes all of the files into the folder, or leaves it as it was, and then names each."""
    try:
        folder.mkdir(parents=True, exist_ok=True)
        for name in files:
            if (folder / name).is_dir():
                sys.exit(f"{folder / name} is a folder")
        with tempfile.TemporaryDirectory(dir=folder, prefix=".publishing-") as staging:
            replace_all(folder, files, pathlib.Path(staging))
    except OSError as error:
        sys.exit(f"cannot write into {folder}: {error.strerror}")
    for name, content in files.items():
        print(told(folder / name, content))


def replace_all(folder, files, staging):
    new, before = staging / "new", staging / "before"
    new.mkdir()
    before.mkdir()
    for name, content in files.items():
        (new / name).write_bytes(content)
        if (folder / name).exists():
            (before / name).write_bytes((folder / name).read_bytes())
    try:
        for name in files:
            os.replace(new / name, folder / name)
    except BaseException:
        for name in files:
            if (new / name).exists():
                continue
            if (before / name).exists():
                os.replace(before / name, folder / name)
            else:
                (folder / name).unlink()
        raise


def told(path, content):
    return f"{path.resolve()} ({len(content):,} bytes)"


def prepare(args):
    base, head = commit_of(args.base), commit_of(args.head)
    diff = output_of("git", "diff", "--no-color", "--no-ext-diff", f"{base}...{head}")
    if not diff and not args.allow_empty:
        sys.exit(f"{args.head} changes nothing since it left {args.base}")
    files = {
        "diff.patch": diff,
        "commits.txt": output_of("git", "log", "--no-color", "--stat", "--format=fuller", f"{base}..{head}"),
    }
    if args.ticket is not None:
        files["ticket.md"] = output_of(
            "gh", "issue", "view", str(args.ticket), "--json", "title,body,comments", "--jq", TICKET_AS_MARKDOWN
        )
    elif args.ticket_file is not None:
        files["ticket.md"] = content_of(args.ticket_file)
    if args.smells is not None:
        files["smells.txt" if args.smells.suffix == ".txt" else "smells.md"] = content_of(args.smells)
    publish(args.out, files)


def artifacts_folder(args):
    if args.artifacts_dir is not None:
        return args.artifacts_dir
    if args.session_dir is not None:
        return args.session_dir / "subagent-artifacts"
    session_file = os.environ.get("PI_SESSION_FILE")
    if not session_file:
        sys.exit("name --artifacts-dir or --session-dir: PI_SESSION_FILE is not set")
    return pathlib.Path(session_file).parent / "subagent-artifacts"


def report_of_run(run_id, reports, folder):
    found = [report for report in reports if REPORT.fullmatch(report.name)["run"] == run_id]
    if len(found) != 1:
        names = "".join(f"\n- {report.name}" for report in found)
        sys.exit(f"{len(found)} reviewer reports of run {run_id} in {folder}{names}")
    return found[0]


def chosen_reports(args, folder):
    if not folder.is_dir():
        sys.exit(f"no folder {folder}")
    reports = [path for path in folder.iterdir() if REPORT.fullmatch(path.name)]
    if args.run_id:
        return [report_of_run(run_id, reports, folder) for run_id in args.run_id]
    if not reports:
        sys.exit(f"no reviewer report in {folder}")
    return sorted(reports, key=lambda path: (path.stat().st_mtime_ns, path.name))[-args.latest :]


def save(args):
    reports = [(path, content_of(path)) for path in chosen_reports(args, artifacts_folder(args))]
    sections = [f"# {args.title}\n".encode()]
    for path, content in reports:
        print(f"from {told(path, content)}")
        sections.append(f"\n## {path.name}\n\n".encode() + content + (b"" if content.endswith(b"\n") else b"\n"))
    publish(args.out.parent, {args.out.name: b"".join(sections)})


def a_run_id(text):
    if not text.strip():
        raise ValueError(text)
    return text


def positive(text):
    number = int(text)
    if number < 1:
        raise ValueError(text)
    return number


def arguments():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False
    )
    commands = parser.add_subparsers(required=True, metavar="prepare|save")

    preparing = commands.add_parser("prepare", allow_abbrev=False)
    preparing.set_defaults(run=prepare)
    preparing.add_argument("--out", type=pathlib.Path, required=True)
    preparing.add_argument("--base", required=True)
    preparing.add_argument("--head", default="HEAD")
    scope = preparing.add_mutually_exclusive_group()
    scope.add_argument("--ticket", type=positive)
    scope.add_argument("--ticket-file", "--scope-file", type=pathlib.Path)
    preparing.add_argument("--smells", type=pathlib.Path)
    preparing.add_argument("--allow-empty", action="store_true")

    saving = commands.add_parser("save", allow_abbrev=False)
    saving.set_defaults(run=save)
    saving.add_argument("--out", type=pathlib.Path, required=True)
    folder = saving.add_mutually_exclusive_group()
    folder.add_argument("--artifacts-dir", type=pathlib.Path)
    folder.add_argument("--session-dir", type=pathlib.Path)
    runs = saving.add_mutually_exclusive_group()
    runs.add_argument("--run-id", type=a_run_id, action="append")
    runs.add_argument("--latest", type=positive, default=2)
    saving.add_argument("--title", default="Review reports")
    return parser.parse_args()


if __name__ == "__main__":
    chosen = arguments()
    chosen.run(chosen)
