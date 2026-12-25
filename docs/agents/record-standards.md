# Record standards: what a closed wayfinder ticket leaves behind

For the session that has just recorded a ticket's answer, and for the reviewer it launches. A ticket's record is its resolution comment, the ADRs and glossary terms it added, its line on the map, and the Questions of other tickets it edited.

## The record review

Run it after recording and before telling Daniel the ticket is closed.

1. **Mechanical check**: `scripts/check-records.py`. It finds comments on open tickets, bare ticket ids, ticket names without their link, a resolution date that differs from the day it was posted, ADR files out of sequence, and "vertical slice" written without its first word, in the tickets and in every tracked Markdown file. Fix every finding.
2. **Reviewer**: export the tickets with `scripts/check-records.py --export ~/Projekte/dm-bench-scratch/record-review/tickets.md`, because the `reviewer` agent has no shell to run `gh` or `git` with. Then launch one background `reviewer` subagent with a fresh context. Give it the ticket's name, the path of the export, the paths of the ADRs and other files this session added or changed, the names of the tickets whose Questions were edited, and this file. It applies every rule below and returns each finding with the rule's name and the text it found, or "no findings".
3. **Fix and report**: fix what it found, then tell Daniel what was found and fixed. A finding you disagree with goes to Daniel with both views. The review runs once per ticket: the fixes are checked with `scripts/check-records.py` and get no second reviewer.

The session that wrote a record reads it the way it meant it, which is why a second agent does the review.

## Formats the rules stand on

The reviewer reads these first; this file repeats none of them.

- `~/.agents/skills/domain-modeling/ADR-FORMAT.md` and `GLOSSARY-FORMAT.md`
- `~/.agents/skills/wayfinder/SKILL.md`: "The Map", "Refer by name" and "Work through the map"
- `docs/agents/issue-tracker.md`: "Wayfinding operations"
- the map's Notes

## When a decision replaces an ADR

The new ADR gets the next number and names the old approach under its Considered Options, with why it was dropped. The old file is removed in the same commit; Git keeps it. Its number is not used again, and `scripts/check-records.py` accepts the gap. The resolution that links the old ADR gets a line naming the new one, with the link changed to the old file at its last commit.

## Rules that need judgement

Each rule names a defect found in the records of 24 December 2026.

- **One decision per ADR.** Two statements a reader could accept and reject separately are two ADRs, each with its own rejected options. A second opening paragraph and a title joined by a comma are where this showed.
- **An ADR earns its place.** It meets all three bars in the ADR format: hard to reverse, surprising without context, a real trade-off. A decision that fails one stays in the resolution comment.
- **A decision lives in one place.** The resolution comment holds the answer, the ADR holds the why, and the map's "Decisions so far" gists and links. The map's Notes hold standing preferences, and another ticket's Question holds a fact as it is known now.
- **An open question is a ticket or a line of fog.** One that was raised and left open sits in exactly one of them.
- **Daniel's reasons as he gave them.** A reason recorded as his uses his scope and his weight: a concern he raised once about one thing is recorded as that.
- **What he chose against a recommendation** is recorded as his choice, with the recommendation named as overruled.
- **Recorded means confirmed.** Every recorded point was put to Daniel and answered. A summary he has not confirmed says so.
- **Every fact says where it comes from**: observed in the running app with its evidence file, read in code or docs with path and line, taken from a research file unchecked, or "not run".
- **One word, one meaning.** A word the records use for a part of DM Bench is in `GLOSSARY.md` and written the same way in every ADR, ticket and comment of this session. A word the glossary already gives a meaning keeps that meaning.
