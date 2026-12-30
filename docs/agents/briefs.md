# Briefs: what a Claude child is told, and at which thinking level

For the agent about to launch a Claude child, or to brief a session on Fable 5.2 in another Herdr pane: that session starts as cold as a child. The allowed models: `AGENTS.md`. Launching, permissions and babysitting: `docs/agents/subagents.md`. A child that already shows a problem: `docs/agents/claude-fixes.md`.

Taken from Anthropic's prompting pages as read on 30 December 2026; sources at the end.

## The brief

A child starts cold: the brief is all it knows. The test is Anthropic's: a capable colleague who has seen neither this repo nor this conversation reads the brief and knows what to do and when to stop.

- **Goal and reason.** Say what the result is for and who reads it. Give each rule its reason ("the report is read on a phone, so keep tables out"): the child extends a reason to cases the rule did not name.
- **Change or report.** These models do what the words say: "suggest" returns suggestions, "change" returns edits. Name which one you want and what stays untouched. Anything beyond the literal task has to be asked for.
- **Done.** A condition the child can check itself: the command that passes, the questions that are answered, the file that exists. A message without a tool call ends the child's run, so its last message is a report to check against this condition.
- **Return.** Ask for every change made, what failed, what was assumed, and what was not read or tested, with facts limited to what its tool results show. Ask for what it did and found. A request to write out its reasoning can be refused (refusal category `reasoning_extraction`); a short explanation of the answer is fine.
- **Goal over plan.** State the goal and the constraints and let the child plan: its reasoning often beats a hand-written sequence. Number the steps only where order or completeness matters.
- **Rules and cautions.** Opus 5.6 can treat another agent's warning as a rule and leave work unfinished, and Fable 5.2 treats an instruction with "never" as absolute. Write a rule as the rule you mean ("ask for approval before deleting files"), and a caution as a fact to check.
- **Format.** Write only the format rules the reader needs: Sonnet 5.6 and Fable 5.2 follow a format or style rule closely, so a rule written for an earlier model can do more than you intend. Where the shape of the output matters, show three to five varied examples inside `<example>` tags.
- **Long material first.** Pasted material of 20,000 tokens or more goes at the top of the brief and the instructions after it. A path the child reads itself is better still.

### State on disk

`docs/agents/subagents.md` has the child commit its output file in its first minutes. Add to the brief:

- After each action that changes something, the child notes what it did and the exact result in its output file. After an interruption that file is its memory. With a memory tool, Sonnet 5.6 can take several actions before it saves a note and then repeat them.
- A relaunched child is told how to start: read the output file and `git log`, skip what they list as done. A fresh child recovers state from files and git well.

### By kind of work

- **Research.** Say what counts as an answer, and ask for each fact to be checked against a second source. For a large question, ask for competing hypotheses and a confidence per finding, kept in the notes.
- **Building.** Tests check the solution; the solution covers every valid input. Ask the child to report a test it finds wrong or a task it finds infeasible, and to leave the test as it is.

## The thinking level

The suffix on the model id (`anthropic/claude-sonnet-5-5:high`) is what Anthropic calls effort. It is the main control over how much a child thinks, checks and calls tools. `AGENTS.md` sets the model and the ceiling per kind of work; this table says where to start under that ceiling.

| Model      | Start at                                                              | Raise                               | At the edges                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opus 5.5   | `medium`                                                              | to `xhigh` for a gain you have seen | `xhigh` and `max`: longer turns and more output                                                                                                                                                   |
| Sonnet 5.5 | `medium` for a well-specified task, `high` for a harder or longer one | to `xhigh` for a gain you have seen | `low`: can skip verifying a change. `low` and `medium`: stops to check in during a long task. `xhigh` and `max`: much longer thinking and replies, and review rounds and related fixes of its own |
| Opus 5.6   | `medium`; `low` where the quality holds                               | when the gain is worth the cost     | `low` and `medium`: an answer that is only a number is occasionally miscalculated                                                                                                                 |
| Sonnet 5.6 | `medium`; `low` where cost comes first                                | to `high`, then `xhigh`; `max` last | `low`: checks its work less. `high` and `xhigh`: long coding occasionally hits the output limit. `max`: many more tokens for no gain, an empty answer, and research that overflows the context    |
| Fable 5.2  | `high`; `medium` where the quality holds                              | to `xhigh` for a gain you have seen | `low` and `medium`: stops early more often. `high` and above: thinks before almost every reply. `xhigh` and `max`: many more tokens for a slight gain, and subagents that review its own work     |

- **The 5.6 and Fable 5.2 rows are Anthropic's recommendations; no comparison of levels is run in Pi.** They come from the effort page, lines 306, 318 and 333 of `references/snapshots/2026-12-30/claude-prompting/build-with-claude_effort.md`, and from "Calibrate effort" on each model's page. Set the level explicitly and test other levels on the task.
- **Fable 5.2 is the model of the session, not of a child.** `subagents.modelScope` leaves it out, so its row is for a session you brief in another pane.
- **A level name means a different amount of work on each model.** Pick the level again when the model changes.
- **Level before wording.** For less thinking, lower the level: on the 5.5 models that works more reliably than asking in the prompt, and on Fable 5.2 an instruction to answer directly did not stop the thinking at `medium` and above. Raise the level before adding text on Sonnet 5.5 for early check-ins, and on Sonnet 5.6 for a search given up too soon.

## Sources

Fetched 30 December 2026; local copies in `references/snapshots/2026-12-30/claude-prompting/`.

- Prompting Claude Opus 5.6: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6
- Prompting Claude Sonnet 5.6: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6
- Prompting Claude Fable 5.2: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2
- Prompting Claude Opus 5.5: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5
- Prompting Claude Sonnet 5.5: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5
- Prompting best practices (the techniques for every model): https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- Effort (levels, defaults and recommendations per model): https://platform.claude.com/docs/en/build-with-claude/effort
- Refusal categories (which model returns which, and the remedy for each): https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/categories
