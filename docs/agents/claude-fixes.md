# Claude children: symptom and tested text

For the agent whose Claude child shows a symptom listed here, and for the agent that briefs a session on Fable 5.2. The allowed models: `docs/agents/subagents.md`. Writing the brief and picking the thinking level: `docs/agents/briefs.md`.

This repo's rule for every text below: run the plain brief first, and add a text only for a symptom you have seen. Anthropic's Opus 5.6, Sonnet 5.6 and Fable 5.2 pages give the matching advice for a migration: keep the prompts you have, and change them only for a behaviour you observe (lines 13, 13 and 217 of their copies). The one exception is in the Fable 5.2 section. A text's price is listed with it where Anthropic states one. The texts are Anthropic's wording, copied from its pages as fetched on 30 December 2026. Their results and prices are Anthropic's measurements, not run here. Each entry links its section and gives that section's line in the page's local copy under `references/snapshots/2026-12-30/claude-prompting/`.

Read "Where a text goes", "Any model", and the model's own section. A section's texts are tested on that model.

## Where a text goes

- **Anthropic's place for a text** is the one its entry names: the system prompt, its start or its end, a system message or a user message. An entry that names no place has a text for which Anthropic names none.
- **For one launch.** Append the text to the end of the brief. The brief reaches the child as its first user message. Where that differs from Anthropic's place, the text in a brief is not run here.
- **For every launch of an agent.** The text belongs in the agent's file under `.pi/agents/`, which is its system prompt.
- **For a running child.** Send the text with `subagent_steer`. A system prompt changes only between conversations.
- **"The user" in a text** is you, the launching agent.
- **A child on the `claude-code` adapter.** Anthropic's Opus 5.6 page says that Claude Code builds its own requests and prompts, so its texts are not needed in Claude Code itself (line 15 of its copy). The other fetched model guides do not say their texts are unnecessary in Claude Code. What the adapter puts into a child's prompt is not run here.

## Any model

**Stopped before done.** The last message announces a next step, offers to carry on, or reports a milestone, and work is still open. Measured on Opus 5.5. Check the report against the brief's done condition, then `subagent_resume` with a message that names the open items, as in Anthropic's example of such a user message:

```text
Your task list still has open items: migrate the remaining two endpoints and update their tests. Continue with them. If one is blocked, say what is blocking it.
```

Give up after two or three resumes of the same task and read the run. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#unattended-agentic-runs), line 53

**Refused.** A safety classifier stopped the child (`stop_reason: "refusal"`, with a category when one is returned; how pi shows it is not run here).

- `reasoning_extraction`: the brief asks for written-out reasoning. Ask for what it did and found.
- Any other category (`cyber`, `cryptanalysis`, `bio`, `frontier_llm`, `general_harms`) or none: tell Daniel the refusal and its category, stop the refused work, and go on only with work that is allowed on its own. The refused request stays unsent, on this model and on every other.

Benign work can be refused too. On the 5.6 models `cryptanalysis` can also flag some math research that seems unrelated to cryptography, Sonnet 5.6 runs classifiers that Sonnet 5.5 leaves out, and Opus 5.6 can decline biology requests that Opus 5.5 answers.

[Source](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/categories), lines 40, 58 and 79 to 87; the Sonnet 5.6 page, line 258; for `reasoning_extraction` also the [Sonnet 5.5 page](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#safeguard-refusals), line 177

**Runs commands in parallel and loads the Mac.** These models start independent tool calls at once. Anthropic's sentence for the opposite, given without a place:

```text
Execute operations sequentially with brief pauses between each step to ensure stability.
```

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices#optimize-parallel-tool-calling), line 510

## Opus 5.5

**Stops partway after a progress report.** Resume as under "Any model". For an agent that runs unattended on every launch, Anthropic's paragraph for the end of the system prompt, from the first request on:

```text
A standing instruction from the user, the person you are working for. It is about how your turns end. A message with no tool call in it ends your turn, and the work stops there until you are asked to continue. The user has seen you end turns in four ways while work they asked for was still owed, and does not want any of them. One: a long summary of what was done that closes by announcing the next step and has no tool call, so the next thing never starts. Two: an offer to carry on with something unless the user would prefer otherwise, which stops to wait for an answer the user was not going to give. Three: a list of decisions for the user when, by your own account, none of them blocks the rest of the work. Four: deciding that this is a good place to report, because the turn has been long or a milestone is done. Status notes are welcome, and so are your recommendations on open decisions, but put them in the same message as your next tool call and carry on with whatever does not depend on the user's answer. If you notice yourself inviting the user to redirect you or offering to wait, delete it and do the next thing. The stops the user does want are the ones where nothing can move without them, or where the thing blocking you is deliberately protected from you. This does not override the need for confirmation on risky or destructive actions.
```

Price: somewhat more tool calls and output tokens, and it carries on where it used to check in, so the rules for risky steps stay in the brief. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#unattended-agentic-runs), line 53

**A group of children should finish sooner.** Opus 5.5 responds strongly to time. Without a time budget to show it, one sentence for the system prompt:

```text
Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.
```

Price: under time pressure it searches and verifies a little less. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#time-signals-for-multi-agent-harnesses), line 110

**Interface work looks generic.** "Avoid a generic AI look" swaps one default style for another. Name the patterns to leave out; Anthropic's example names a cream or off-white background, italic accent words in headlines, numbered "01/02/03" section labels, monospace labels and pill-shaped buttons. Check which styles the next result uses instead and extend the list. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5#frontend-design-defaults), line 160

## Sonnet 5.5

**Checks in before the work is done.** Seen at `low` and `medium`: it confirms a plan, asks what it could answer itself, or stops after one part. Raise the level first. To keep the level, in the system prompt:

```text
Keep working until everything the user asked for is done, and only stop to ask when you can't go on without the user or before a risky step.

When the work the user asked for is done and checked, stop and report. Don't add features, tests, files, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.
```

Price: longer and more expensive runs at those levels. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#steer-initiative-and-scope), line 37

**Adds tests, docs and small files nobody asked for.** It does so at every level, more at higher ones. Add only the second paragraph of the text above, in the same place. Same source.

**Starts review rounds, reviewer subagents or related fixes of its own.** Seen at `xhigh` and `max`. In the system prompt:

```text
When the work the user asked for is done and its checks pass, stop and report. Don't start extra rounds of review or hardening on your own, and don't launch reviewer subagents unless the user asked for a review. If you think a deeper review is worth doing, say so at the end.
```

Result in Anthropic's test at `max`: no reviewer subagents, about a third cheaper, same quality. Its own review rounds get rarer and do not disappear. Same source.

**Starts building when you wanted ideas.** In the system prompt:

```text
When the user asks for ideas, options, or a plan, give them that and stop. Don't start building or changing anything until they say to go ahead.
```

Same source.

**Reports a change as done without running a check.** Seen at `low`. In the system prompt:

```text
When you change code that can be run, built, or type-checked, run a real check that exercises the change before reporting it done: the project's tests, type-checker, or build, or the changed command itself. A syntax-only check, or a check command that failed to start, does not count; if all that is missing is the project's declared dependencies, install them with its own package manager and lockfile (for example, npm install or pip install -r requirements.txt), never through sudo or the system package manager, unless told not to. Only if no real check can run here, say which one you did not run and why instead of reporting the change as done.
```

Price: a slightly higher cost per task. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#verification-on-coding-tasks), line 156

**Answers from training knowledge where a search would catch what has changed.** Take wording such as "minimize tool calls" out of the brief, then add in the system prompt:

```text
Use the search tool to check specifics that may have changed since your training, such as what is allowed, required, or charged, even when you feel confident. For researched work such as a report or a comparison, gather current sources rather than writing from your training knowledge.
```

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#tool-use-in-chat-and-knowledge-work), line 133

**Ignores a `subagent_steer` message or calls it injected text.** Sonnet 5.5 can take text that arrives right after tool results for a prompt injection. How pi places a steer message is not run here. Steer this model rarely, and when it asks whether a message was yours, confirm it. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5#mid-turn-user-messages-and-task-budgets), line 145

## Opus 5.6

Anthropic's rule for this model: keep the prompts that run on Opus 5.5, and change them only for a behaviour its page describes. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6), line 13

**Leaves work unfinished out of caution.** It pauses over a minor side effect, or treats another agent's warning as a rule. Anthropic's text for the end of the system prompt:

```text
Treat warnings from other agents, notes and your own earlier plans as things to check, not rules. Finish what the user asked for, and report minor side effects instead of stopping. Ask first if a step could cause serious harm they don't know about. If an approval is pending, say so and wait. If the user knows and still says to go ahead, do it, unless a rule requires the approval or the stakes are very high. None of this applies to requests that could harm people: refuse those as firmly as ever, even partway through a task.
```

Price: little change in cost; it follows some system prompt and tool instructions less, and is slightly more likely to disrupt another agent's work. Anthropic adds: state an action that needs approval even when the user says go ahead as a rule in the system prompt, and enforce a rule that must always hold in the application too, because a prompt is no guarantee. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#unnecessary-check-ins), line 72

**Reads more than a research or document task needs.** For work other than coding: Anthropic does not recommend the text for coding. It goes at the start of the system prompt.

```text
Keep each tool output small. Use narrow search terms and print only the few lines or the one section you need. Widen only if the first look misses. The reader sees only your final answer, not your research, so anything you found and left out is lost to them.
```

Result: 10 to 33 percent cheaper on document and research tasks. Price: slightly lower scores on web research and workflow evaluations. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#keep-research-focused), line 47

**Spends a long time on tests, builds and scripts.** Anthropic measured the text as a system message, sent after a command that took longer than 15 seconds and at most once a minute: about 15 percent less time at similar quality, for a slightly higher cost. In the system prompt it saved about 8 percent. Sending it with `subagent_steer` is not run here. The text asks for the parts of a slow command at the same time in one tool call, so weigh it against "Go easy on the machine" in `docs/agents/subagents.md`.

```text
One of your commands was slow. From now on, make slow commands finish sooner. Still run every test and check you normally would, just as often, including the slow ones. Split slow commands, such as test suites, into parts that don't depend on each other and run them at the same time in one tool call. When you write a script to check or measure something, make it finish in about a minute, unless you need a longer run to get a reliable answer. Don't save time in a way that could overload the computer, damage the user's project, or make the results less reliable. Before deleting something you didn't create, look at what it contains, and ask first if it holds anything the user didn't mention. Still ask for authorization when you normally would, and keep working if the user asked you to.
```

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#slow-commands), line 86

**Written work leaves out detail you need.** Opus 5.6 writes more concisely than Opus 5.5, and in rare cases too tersely for detailed work. Anthropic's text for the system prompt:

```text
Do not set yourself a word, page or item target. Keep each point tight, but never shorten the work by leaving points out: the reader uses it as the full record and will not re-read the sources, so anything omitted is lost to them. Keep any summary short and let the body run as long as the material needs.
```

Price on legal and research tasks: responses 25 to 35 percent longer and 15 to 25 percent more expensive, so Anthropic says not to add it by default. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#full-detail-in-written-work), line 111

**Its writing is hard to follow.** No text: take outdated style rules out of the brief and the agent file, such as a rule to drop grammar for brevity. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#writing-style), line 121

**Interface work comes out plain.** It keeps visual work simple unless asked for more. Anthropic puts the text in the user message that asks for the work. A brief is such a message; the text in a brief is not run here.

```text
Make visuals look better.
```

Price: about 15 to 40 percent more output tokens, and requests that take considerably longer. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#visual-quality), line 157

## Sonnet 5.6

**Stops to ask too often.** Anthropic's text for the end of the system prompt:

```text
Finish the whole task before you reply. If a detail is unclear, choose the most sensible option, keep going, and say what you chose. Only stop to ask before a step that is risky or hard to undo and that the user hasn't approved.
```

Result: it stopped much less often on vague requests. Price: it guesses where it should have asked, makes more edits nobody requested, and uses more output tokens. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#questions-and-changes), line 94

**Makes changes or sends messages nobody asked for.** Use the text above and put this paragraph directly after it:

```text
Make the smallest change that fully does what the user asked. If they only ask a question, answer it without changing anything. If you think another change or a message to someone else would help, suggest it instead of doing it.
```

Result: unwanted changes and messages got much less common on office tasks, and less so on coding tasks. Price: it sometimes skips a small fix you wanted and did not name. Same source.

**Research runs through search after search.** Mostly at `max`, it can search until the request ends in a context overflow. Lower the level, or add this text, which Anthropic tested as an addition to a long system prompt:

```text
Search results are long and your context window is limited. Run only a few searches at a time, and write your answer once each part of the question has a good source, instead of re-checking facts you already have.
```

Result: no overflow errors, and 30 percent or more fewer web calls and input tokens. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#long-web-research), line 112

**Research gives up too early on a hard answer.** Raise the level. A time limit in the system prompt can also make it stop early, so take one out of the agent file and the brief. Same source.

**The report leaves out important details.** Anthropic's text for the end of the system prompt:

```text
When you report on your work, mention every change you made and anything important that failed, that you assumed, or that you didn't read or test. Only state as fact what your tool results show. Leave out routine steps.
```

Result on office tasks: reports left out key facts less often. Price: reports about 20 to 25 percent longer. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#final-reports), line 167

**Repeats actions after an interruption or a relaunch.** Anthropic measured the text with a memory tool and names no place for it. Here the output file is that memory (`docs/agents/briefs.md`, "State on disk"); the text with the output file named in place of memory is not run here.

```text
After each action that changes something, and before your next tool call, save to memory what you did and the exact result it returned, including any ID. When you resume, don't repeat an action that your notes list as done.
```

Result: it finished more interrupted tasks correctly. Price: about 8 percent more requests, and notes that are more often out of date. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#save-progress-to-memory), line 177

**Pauses between actions while driving an app.** The text helps only when the app responds at once and the tool takes several actions in one call and returns a screenshot after each call. Anthropic says to add it to "your prompt" and names no place.

```text
Put every action you can predict into one call. The application responds at once, so don't wait; a screenshot comes back after each call.
```

Result: nearly no pauses on basic tasks in simulated office applications. Price: it sees the screen only after the last action, so leave the text out when screens load slowly or each action has to be checked. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#computer-use), line 126

**A reply comes back empty.** Thinking counts toward the output limit: at `max` it can use the limit up and leave an empty answer, and a long coding task occasionally reaches it at `high` and `xhigh`. Lower the level. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#calibrate-effort), line 42; the remedy is on the effort page, line 337 of its copy

**A very long run ends without a final message.** The context window filled while it kept calling tools. Anthropic's remedy is compaction, which is the harness's part; how pi compacts a child is not run here. From the launching side, split the task and have results written to the output file as they settle. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6#compaction), line 187

## Fable 5.2

For the agent that briefs a Fable 5.2 session in another Herdr pane; the models a child may run on are in `.pi/settings.json`. The way to send that session a text is in `docs/agents/subagents.md`, "No waiting on another pane in the foreground". Where Anthropic's place for a text is the system prompt, a text sent that way is not run here.

**Ends a turn before the work is done.** It lists what is left, offers to continue, or stops at an ordinary obstacle such as a timeout, more often at `low` and `medium`. For agentic work at `low` or `medium`, Anthropic recommends the text without waiting for the symptom (line 41). Its text for the system prompt, offered as a starting point to adapt:

```text
# Finishing work
Please avoid stopping while you still owe work the user asked for. Be persistent and do not stop unless needed.

While status notes are welcome, as is clarifying with the user on open decisions, carry on with work that does not depend on the user's answer without unnecessary stops.

If you notice yourself inviting the user to redirect you or offering to wait, instead proceed on the next part of the task. You may meet ordinary obstacles like errors, timeouts, locked files, empty results or failing tools. Diagnose them first, and when they are not real blockers, work through them with the access you have (wait and retry, fix the request, use another tool or source) rather than stopping unnecessarily.

If someone clearly decided something is a hard blocker, such as a file marked not to be touched, access that was intentionally withheld, or a safety guardrail, leave it alone, say plainly what you found, and look for another safe way to finish the task. Stopping before the task is complete is very rarely merited, as in when the task can't move forward without user input, or where the blocker is deliberate and should not be worked past. This does not override the need for confirmation on risky or destructive actions.
```

Result when Anthropic replayed recorded sessions from an agentic coding product at `medium`, with a version of this text: about half as many sessions ended with unfinished work that could have been continued. Endings that list what remains and then stop stayed. Price: about 30 percent more output tokens, and it asks less often, so Anthropic says to keep your own confirmation step for risky or irreversible actions. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#finish-the-whole-task), line 49

**Asks for approvals it does not need, or holds routine work.** Cautious instructions build up in memory, notes and instruction files, and Fable 5.2 follows them closely. Anthropic saw this mostly when several agents worked together. No text; Anthropic's remedies:

- Delete the notes and instructions whose reason no longer holds, such as an old "never retry".
- Name the routine steps it may take on its own. "Act more freely" is too vague.
- Remove or narrow a stop condition such as "stop and review at the first error".
- It treats an instruction with "never" as absolute. Write "ask for approval before deleting files" where that is what you mean.
- Name the exact actions that need approval. A rule that listed "sending messages to people outside this conversation" made it hold back about half of its routine requests to colleagues and other teams, on simulated tasks with nobody there to approve.
- Approve by naming the action ("Yes, run the migration on the staging database"), where you might have sent "go".

[Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#keep-caution-from-piling-up), line 152; the approvals are at line 72

**Copies existing code where you wanted it restructured, or reports a problem and leaves it.** It adds to the existing structure when the prompt is silent on who owns the code or presents it as someone else's. Anthropic's sentence for code it should improve as it works, given without a place:

```text
You are the owner and long-term maintainer of this codebase, and its design is up to you.
```

Result on small coding tasks: it consolidated duplicated code in about 75 percent of runs, against under 10 percent without the sentence. Price: 70 to 80 percent more output tokens, and changes nobody asked for, many of them new tests and documentation; in some runs it changed how an existing feature behaves. Its closing summary often left out small changes, so read the diff. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#say-who-owns-the-code), line 78

**Adds tests, docs or refactors nobody asked for.** Daniel's `~/.pi/agent/AGENTS.md:5` holds the ownership sentence above, read there on 30 December 2026. How Pi passes that file to a session is not run here. A scope rule does not cancel the sentence: with "No drive-by refactors, renames or cleanups" earlier in the same prompt, it still consolidated duplicated code in more than half of runs. Anthropic's remedy is to leave the sentence out where the code should change as little as possible. Same source.

**Starts more subagents than the task needs.** How much it delegates depends on the harness: where the prompts invite delegation it delegated readily, and at `xhigh` and `max` it used subagents to review its own work. Anthropic's order: first review the lines that tell it to delegate, in the system prompt, skills and agent files. Then change the subagent tool's description: what a subagent adds to the cost, when delegation is worth it, and how to brief one. At `high`, a longer description focused on the cost roughly halved the number of subagents against a shorter one. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#set-expectations-for-subagents), line 136

**A final report or handoff is hard to follow.** Its reader has not seen the tool calls or the files behind it. Fable 5.2 follows style rules closely, and a hard limit such as "one instruction per sentence, in 20 words or fewer" can make its prose choppy. First take out the style rules you no longer need. Then Anthropic's text for the system prompt:

```text
# Communicating clearly
Write for an intelligent but low-context reader. The person reading has not seen your tool calls, your reasoning or the files you opened, and may be switching in from other work. Messages should generally be self-contained: the reader should understand what you mean without having to dig for other context. Put the key points in the first few sentences. Practice progressive disclosure in your sentence order, and do not use undefined references and ideas in line 1 that won't make sense until the reader reaches line 12.

Use plain words, and write in clear, understandable full sentences. Do not use a term or abbreviation that you made up during the work. Say what the thing is in a way any reader would understand. Write mostly in the style of ASD-STE100 Simplified Technical English: short sentences, one idea per sentence, active voice, and consistently using the same word for the same thing. Use a paragraph of flowing prose where ideas connect, and keep bullets for lists of separate items. Leave out unnecessary details unless the reader asks and practice concision, but do ensure that your messages have the key context. Aim to make your user-facing text as human-readable and clear as possible.
```

Result on agentic tasks: final reports less dense, with fewer semicolons, and shorter sentences on workflow automation tasks. [Source](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2#make-reports-easy-to-follow), line 177; the style rules are at line 174
