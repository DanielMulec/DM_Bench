# Claude children: symptom and tested text

For the agent whose Claude child shows a symptom listed here. The allowed models: `AGENTS.md`. Writing the brief and picking the thinking level: `docs/agents/briefs.md`.

Anthropic's rule for every text below: run the plain brief first, and add a text only for a symptom you have seen. Each text has a price, listed with it. The texts are Anthropic's wording, copied on 24 December 2026; each entry links its section.

Read "Where a text goes", "Any model", and the child's model's section if it has one. Opus 5.6 and Sonnet 5.6 have no section here, and the texts in a 5.5 section are tested on that model alone.

## Where a text goes

- **Where Anthropic measured it.** In the system prompt, at its end unless the entry says otherwise.
- **For one launch.** Append the text to the end of the brief. The brief reaches the child as its first user message, so this placement is not the measured one, and the comparison is not run here.
- **For every launch of an agent.** The text belongs in the agent's file under `.pi/agents/`, which is its system prompt.
- **For a running child.** Send the text with `subagent_steer`. A system prompt changes only between conversations.
- **"The user" in a text** is you, the launching agent.
- **A child on the `claude-code` adapter** gets Claude Code's own prompts, and Anthropic says its texts are not needed there.

## Any model

**Stopped before done.** The last message announces a next step, offers to carry on, or reports a milestone, and work is still open. Measured on Opus 5.5. Check the report against the brief's done condition, then `subagent_resume` with a message that names the open items, as in Anthropic's example:

```text
Your task list still has open items: migrate the remaining two endpoints and update their tests. Continue with them. If one is blocked, say what is blocking it.
```

Give up after two or three resumes of the same task and read the run. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#unattended-agentic-runs)

**Refused.** A safety classifier stopped the child (`stop_reason: "refusal"` with a category; how pi shows it is not run here).

- `reasoning_extraction`: the brief asks for written-out reasoning. Ask for what it did and found.
- `cyber` or `frontier_llm`: relaunch fresh on another of the Claude models `AGENTS.md` allows. Anthropic's server-side fallback retries these two categories, on Claude Sonnet 5; a retry on an allowed model is not run here.
- `bio` or `general_harms`: report the category, and read Anthropic's [guidance for it](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/categories) before any retry. Anthropic's fallback does not retry these.

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#safeguard-refusals)

**Runs commands in parallel and loads the Mac.** These models start independent tool calls at once. Anthropic's sentence for the opposite:

```text
Execute operations sequentially with brief pauses between each step to ensure stability.
```

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices#optimize-parallel-tool-calling)

## Opus 5.5

**Stops partway after a progress report.** Resume as under "Any model". For an agent that runs unattended on every launch, Anthropic's paragraph for the end of the system prompt, from the first request on:

```text
A standing instruction from the user, the person you are working for. It is about how your turns end. A message with no tool call in it ends your turn, and the work stops there until you are asked to continue. The user has seen you end turns in four ways while work they asked for was still owed, and does not want any of them. One: a long summary of what was done that closes by announcing the next step and has no tool call, so the next thing never starts. Two: an offer to carry on with something unless the user would prefer otherwise, which stops to wait for an answer the user was not going to give. Three: a list of decisions for the user when, by your own account, none of them blocks the rest of the work. Four: deciding that this is a good place to report, because the turn has been long or a milestone is done. Status notes are welcome, and so are your recommendations on open decisions, but put them in the same message as your next tool call and carry on with whatever does not depend on the user's answer. If you notice yourself inviting the user to redirect you or offering to wait, delete it and do the next thing. The stops the user does want are the ones where nothing can move without them, or where the thing blocking you is deliberately protected from you. This does not override the need for confirmation on risky or destructive actions.
```

Price: somewhat more tool calls and output tokens, and it carries on where it used to check in, so the rules for risky steps stay in the brief. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#unattended-agentic-runs)

**A group of children should finish sooner.** Opus 5.5 responds strongly to time. Without a time budget to show it, one sentence:

```text
Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.
```

Price: under time pressure it searches and verifies a little less. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#time-signals-for-multi-agent-harnesses)

**Interface work looks generic.** "Avoid a generic AI look" swaps one default style for another. Name the patterns to leave out; Anthropic's example names a cream or off-white background, italic accent words in headlines, numbered "01/02/03" section labels, monospace labels and pill-shaped buttons. Check which styles the next result uses instead and extend the list. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#frontend-design-defaults)

## Sonnet 5.5

**Checks in before the work is done.** Seen at `low` and `medium`: it confirms a plan, asks what it could answer itself, or stops after one part. Raise the level first. To keep the level:

```text
Keep working until everything the user asked for is done, and only stop to ask when you can't go on without the user or before a risky step.

When the work the user asked for is done and checked, stop and report. Don't add features, tests, files, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.
```

Price: longer and more expensive runs at those levels. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#steer-initiative-and-scope)

**Adds tests, docs and small files nobody asked for.** It does so at every level, more at higher ones. Add only the second paragraph of the text above. Same source.

**Starts review rounds, reviewer subagents or related fixes of its own.** Seen at `xhigh` and `max`.

```text
When the work the user asked for is done and its checks pass, stop and report. Don't start extra rounds of review or hardening on your own, and don't launch reviewer subagents unless the user asked for a review. If you think a deeper review is worth doing, say so at the end.
```

Result in Anthropic's test at `max`: no reviewer subagents, about a third cheaper, same quality. Its own review rounds get rarer and do not disappear. Same source.

**Starts building when you wanted ideas.**

```text
When the user asks for ideas, options, or a plan, give them that and stop. Don't start building or changing anything until they say to go ahead.
```

Same source.

**Reports a change as done without running a check.** Seen at `low`.

```text
When you change code that can be run, built, or type-checked, run a real check that exercises the change before reporting it done: the project's tests, type-checker, or build, or the changed command itself. A syntax-only check, or a check command that failed to start, does not count; if all that is missing is the project's declared dependencies, install them with its own package manager and lockfile (for example, npm install or pip install -r requirements.txt), never through sudo or the system package manager, unless told not to. Only if no real check can run here, say which one you did not run and why instead of reporting the change as done.
```

Price: a slightly higher cost per task. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#verification-on-coding-tasks)

**Answers from training knowledge where a search would catch what has changed.** Take wording such as "minimize tool calls" out of the brief, then add:

```text
Use the search tool to check specifics that may have changed since your training, such as what is allowed, required, or charged, even when you feel confident. For researched work such as a report or a comparison, gather current sources rather than writing from your training knowledge.
```

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#tool-use-in-chat-and-knowledge-work)

**Ignores a `subagent_steer` message or calls it injected text.** Sonnet 5.5 can take text that arrives right after tool results for a prompt injection. How pi places a steer message is not run here. Steer this model rarely, and when it asks whether a message was yours, confirm it. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#mid-turn-user-messages-and-task-budgets)
