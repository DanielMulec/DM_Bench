#!/usr/bin/env python3
"""Mechanical checks on the planning records: the wayfinder map, its tickets, the ADRs and the
other tracked Markdown files.

Run before a ticket is reported closed. Exits 1 when it finds something.
The rules that need judgement are in docs/agents/record-standards.md.

Usage: scripts/check-records.py [map issue number] [--export FILE]
       Without a number it takes the open issue labelled wayfinder:map.
       --export FILE also writes the map and every ticket (title, state, body, comments) to FILE
       as Markdown, for a reviewer subagent that has no shell to run gh with.
"""
import datetime
import json
import pathlib
import re
import subprocess
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
BARE_ID = re.compile(r"(?<![\w/&])#\d+\b")
RESOLUTION_DATE = re.compile(r"Decided with Daniel on (\d{1,2} [A-Z][a-z]+ \d{4})")
# The unit DM Bench is built in is a "vertical slice", written in full every time.
BARE_SLICE = re.compile(r"(?<![.\w])(?<!vertical[\s-])slices?\b", re.IGNORECASE)
# Other things that are called slices, each listed as the exact phrase the records use.
OTHER_SLICES = ["store of 53 slices"]  # Zustand's word for a part of a store, in the facts about Orca


def gh(*args):
    return json.loads(subprocess.check_output(["gh", *args], cwd=REPO_ROOT))


def find_map():
    maps = gh("issue", "list", "--label", "wayfinder:map", "--state", "open", "--json", "number")
    if len(maps) != 1:
        sys.exit(f"expected one open issue labelled wayfinder:map, found {len(maps)}: pass its number")
    return maps[0]["number"]


def bare_slices(text):
    for phrase in OTHER_SLICES:
        text = text.replace(phrase, "")
    return [text[max(0, m.start() - 20) : m.end() + 10].replace("\n", " ") for m in BARE_SLICE.finditer(text)]


def slice_problems(where, text):
    return [f'{where}: "…{found}…" says slice; write "vertical slice"' for found in bare_slices(text)]


def unlinked_titles(text, titles):
    found = []
    for title in titles:
        for match in re.finditer(re.escape(title), text):
            linked = text[: match.start()].endswith("[") and text[match.end() :].startswith("](")
            if not linked:
                found.append(title)
                break
    return found


def export(tickets, path):
    parts = []
    for number, ticket in tickets.items():
        parts.append(f"# Issue {number}: {ticket['title']} [{ticket['state']}]\n\n## Body\n\n{ticket['body']}\n")
        for comment in ticket["comments"]:
            parts.append(f"## Comment on issue {number}, posted {comment['createdAt']}\n\n{comment['body']}\n")
    pathlib.Path(path).write_text("\n".join(parts))


def check_tracker(map_number, export_path=None):
    problems = []
    repo = gh("repo", "view", "--json", "nameWithOwner")["nameWithOwner"]
    children = gh("api", "--paginate", f"repos/{repo}/issues/{map_number}/sub_issues")
    fields = "title,body,state,comments"
    tickets = {map_number: gh("issue", "view", str(map_number), "--json", fields)}
    for child in children:
        tickets[child["number"]] = gh("issue", "view", str(child["number"]), "--json", fields)
    titles = {number: ticket["title"] for number, ticket in tickets.items()}
    if export_path:
        export(tickets, export_path)

    for number, ticket in tickets.items():
        name = f'"{ticket["title"]}"'
        comments = ticket["comments"]
        is_map = number == map_number
        if is_map and comments:
            problems.append(f"{name}: the map has {len(comments)} comment(s); the map is its body")
        elif not is_map and ticket["state"] == "OPEN" and comments:
            problems.append(f"{name}: open ticket with {len(comments)} comment(s); a comment holds only the resolution")
        elif not is_map and ticket["state"] == "CLOSED" and len(comments) != 1:
            problems.append(f"{name}: closed ticket with {len(comments)} comments; the resolution is one comment")

        parts = [("body", ticket["body"])] + [("resolution comment", c["body"]) for c in comments]
        others = [title for other, title in titles.items() if other != number]
        problems += slice_problems(f"{name}, title", ticket["title"])
        for where, text in parts:
            problems += slice_problems(f"{name}, {where}", text)
            ids = sorted(set(BARE_ID.findall(text)))
            if ids:
                problems.append(f"{name}, {where}: bare ids {', '.join(ids)}; name the ticket and wrap its link")
            for title in unlinked_titles(text, others):
                problems.append(f'{name}, {where}: "{title}" is named without its link')

        for comment in comments:
            stated = RESOLUTION_DATE.search(comment["body"])
            if not stated:
                continue
            posted = datetime.datetime.fromisoformat(comment["createdAt"].replace("Z", "+00:00")).astimezone()
            if stated.group(1) != f"{posted.day} {posted:%B %Y}":
                problems.append(f"{name}, resolution comment: says {stated.group(1)}, posted {posted.day} {posted:%B %Y}")
    return problems


def replaced_adr_numbers():
    """Numbers of ADRs that were deleted because a later ADR replaced them. A number is never reused."""
    deleted = subprocess.run(
        ["git", "log", "--diff-filter=D", "--name-only", "--format=", "--", "docs/adr"],
        cwd=REPO_ROOT, capture_output=True, text=True,
    ).stdout + subprocess.run(
        ["git", "diff", "--cached", "--diff-filter=D", "--name-only", "--", "docs/adr"],
        cwd=REPO_ROOT, capture_output=True, text=True,
    ).stdout
    return {int(number) for number in re.findall(r"docs/adr/(\d{4})-", deleted)}


def check_adrs():
    problems = []
    files = sorted((REPO_ROOT / "docs" / "adr").glob("*.md"))
    replaced = replaced_adr_numbers()
    position = 0
    for path in files:
        match = re.fullmatch(r"(\d{4})-[a-z0-9-]+\.md", path.name)
        if not match:
            problems.append(f"{path.name}: file name is not NNNN-slug.md")
            continue
        position += 1
        while position in replaced and position != int(match.group(1)):
            position += 1
        if int(match.group(1)) != position:
            problems.append(f"{path.name}: number {match.group(1)} where {position:04d} is next in sequence")
        if not path.read_text().startswith("# "):
            problems.append(f"{path.name}: first line is not a '# title'")
    return problems


def check_words():
    problems = []
    tracked = subprocess.check_output(["git", "ls-files", "*.md"], cwd=REPO_ROOT, text=True).split()
    for name in tracked:
        problems += slice_problems(name, (REPO_ROOT / name).read_text())
    return problems


def main():
    args = sys.argv[1:]
    export_path = None
    if "--export" in args:
        at = args.index("--export")
        export_path = args[at + 1]
        del args[at : at + 2]
    map_number = int(args[0]) if args else find_map()
    problems = check_adrs() + check_words() + check_tracker(map_number, export_path)
    for problem in problems:
        print(f"- {problem}")
    print(f"{len(problems)} finding(s)" if problems else "records clean")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
