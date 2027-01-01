# Claude children: symptom → remedy index

For the agent whose Claude child shows a symptom, and for the agent briefing a Fable 5.2 session in another pane. Allowed models: `docs/agents/subagents.md`. Writing the brief and picking the thinking level: `docs/agents/briefs.md`.

Run the plain brief first; add a text only for a symptom seen. Anthropic's Opus 5.6, Sonnet 5.6 and Fable 5.2 pages give the same migration advice (lines 13, 13, 217 of their copies); the Fable 5.2 `low`/`medium` entry is the exception. The texts themselves are verbatim in `references/snapshots/2026-12-30/claude-prompting/`; results and prices are Anthropic's measurements, not run here. Each entry names the snapshot file and line.

Base folder: `references/snapshots/2026-12-30/claude-prompting/` (local-only, in the main checkout; from a worktree reach it via the main checkout's path). Short names below: `best-practices` = `build-with-claude_prompt-engineering_claude-prompting-best-practices.md`; `opus-5-5`, `sonnet-5-5`, `opus-5-6`, `sonnet-5-6`, `fable-5-2` = `build-with-claude_prompt-engineering_prompting-claude-<model>.md`; `effort` = `build-with-claude_effort.md`; `refusal-categories` = `build-with-claude_refusals-and-fallback_reference_categories.md`.

## Where a text goes

- Anthropic's place is the one its entry names: the system prompt (its start or end), a system message or a user message. An entry naming none has no place from Anthropic.
- **One launch:** append to the end of the brief. The brief reaches the child as its first user message; where that differs from Anthropic's place, the text in a brief is not run here.
- **Every launch of an agent:** the text belongs in the agent's file under `.pi/agents/` (its system prompt).
- **A running child:** send with `subagent_steer`; a system prompt changes only between conversations.
- "The user" in a text is you, the launching agent.
- **A child on the `claude-code` adapter:** Anthropic's Opus 5.6 page says Claude Code builds its own requests and prompts, so its texts are not needed there (`opus-5-6:15`). The other model guides do not say that. What the adapter puts into a child's prompt is not run here.

## Any model

- **Stopped before done:** check the report against the brief's done condition, then `subagent_resume` naming the open items (Opus 5.5 example user message, `opus-5-5:53`). Give up after two or three resumes and read the run.
- **Refused** (`stop_reason: "refusal"`, with a category when returned; how pi shows it is not run): for `reasoning_extraction`, ask for what it did and found; for any other category (`cyber`, `cryptanalysis`, `bio`, `frontier_llm`, `general_harms`) or none, tell Daniel the refusal and category, stop that work, and go on only with work allowed on its own. The refused request stays unsent on every model. Benign work can be refused: on 5.6 `cryptanalysis` flags some unrelated math research, Sonnet 5.6 runs classifiers Sonnet 5.5 omits, and Opus 5.6 declines some biology Opus 5.5 answers (`refusal-categories:40,58,79-87`; `sonnet-5-6:258`; `sonnet-5-5:177`).
- **Runs commands in parallel and loads the Mac:** add `"Execute operations sequentially with brief pauses between each step to ensure stability."` (no place; `best-practices:510`).

## Opus 5.5

- **Stops partway after a progress report:** resume as under Any model. For an agent running unattended on every launch, add Anthropic's paragraph for the end of the system prompt (`opus-5-5:53`). Price: somewhat more tool calls and output tokens; it carries on where it used to check in, so risky-step rules stay in the brief.
- **A group of children should finish sooner:** add `"Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better."` to the system prompt (`opus-5-5:110`). Price: slightly less searching and verifying.
- **Interface work looks generic:** "Avoid a generic AI look" swaps one default style for another. Name the default patterns to leave out (cream background, italic accent words, numbered "01/02/03" labels, monospace labels, pill buttons) and check what the next result uses instead; no fixed text (`opus-5-5:160`).

## Sonnet 5.5

- **Checks in before the work is done** (`low`/`medium`): raise the level first; if keeping it, add the "Keep working until everything..." system-prompt text (`sonnet-5-5:37`). Price: longer and more expensive runs.
- **Adds tests, docs and small files nobody asked for:** add only the second paragraph of that text (`sonnet-5-5:37`); it does so at every level, more at higher ones.
- **Starts review rounds, reviewer subagents or related fixes of its own** (`xhigh`/`max`): add the "When the work ... stop and report" text to the system prompt (`sonnet-5-5:37`). Result in Anthropic's test at `max`: no reviewer subagents, about a third cheaper, same quality; its own review rounds get rarer but do not disappear.
- **Starts building when you wanted ideas:** add the "When the user asks for ideas..." system-prompt text (`sonnet-5-5:37`).
- **Reports a change done without running a check** (`low`): add the run-a-real-check system-prompt text (`sonnet-5-5:156`). Price: slightly higher cost per task.
- **Answers from training knowledge where a search would catch changes:** remove wording such as "minimize tool calls", then add the search-check system-prompt text (`sonnet-5-5:133`).
- **Ignores a `subagent_steer` message or calls it injected text:** it can take text that arrives right after tool results for a prompt injection (how pi places a steer is not run here). Steer this model rarely, and confirm the message was yours when it asks (`sonnet-5-5:145`).

## Opus 5.6

- **Leaves work unfinished out of caution** (pauses over a minor side effect, treats another agent's warning as a rule): add Anthropic's end-of-system-prompt text (`opus-5-6:72`). Price: little cost change; follows some prompt/tool instructions less and can disrupt another agent's work. Anthropic adds: state an approval rule in the system prompt and enforce it in the app too, since a prompt is no guarantee.
- **Reads more than a research or document task needs** (not recommended for coding): add the keep-tool-output-small text at the start of the system prompt (`opus-5-6:47`). Result: 10–33% cheaper on document/research tasks; slightly lower scores on web research and workflow evaluations.
- **Spends a long time on tests, builds and scripts:** Anthropic measured the split-slow-commands text as a system message after a command over 15 s and at most once a minute (about 15% less time at similar quality, slightly higher cost), or as system prompt (about 8% saved). Sending it with `subagent_steer` is not run here. It asks for simultaneous tool calls, so weigh it against "Go easy on the machine" in `docs/agents/subagents.md` (`opus-5-6:86`).
- **Written work leaves out detail you need:** add the "Do not set yourself a word..." system-prompt text (`opus-5-6:111`). Price on legal/research tasks: responses 25–35% longer, 15–25% more expensive; Anthropic says not to add it by default.
- **Writing is hard to follow:** remove outdated style rules from the brief and agent file, such as dropping grammar for brevity; no text (`opus-5-6:121`).
- **Interface work comes out plain:** add `"Make visuals look better."` to the user message asking for the work; in a brief it is not run here (`opus-5-6:157`). Price: about 15–40% more output tokens and longer requests.

## Sonnet 5.6

- **Stops to ask too often:** add the "Finish the whole task..." end-of-system-prompt text (`sonnet-5-6:94`). Result: stopped much less often on vague requests. Price: guesses where it should ask, makes more unrequested edits, uses more output tokens.
- **Makes changes or sends messages nobody asked for:** put the "Make the smallest change..." paragraph directly after the previous text (`sonnet-5-6:94`). Result: much fewer unwanted changes/messages on office tasks, less so on coding; sometimes skips a small fix you wanted and did not name.
- **Research runs through search after search**, mostly at `max`, until context overflow: lower the level or add the "Search results are long..." system-prompt text (`sonnet-5-6:112`). Result: no overflow errors, 30%+ fewer web calls and input tokens.
- **Research gives up too early on a hard answer:** raise the level; remove any time limit from the agent file and brief (`sonnet-5-6:112`).
- **The report leaves out important details:** add the "When you report on your work..." end-of-system-prompt text (`sonnet-5-6:167`). Result on office tasks: fewer omitted key facts; price: reports about 20–25% longer.
- **Repeats actions after an interruption or relaunch:** Anthropic's memory text is measured with a memory tool and names no place; here the output file is that memory (`docs/agents/briefs.md`, "State on disk"), and the text with the output file in place of memory is not run here (`sonnet-5-6:177`). Result: finished more interrupted tasks correctly; price: about 8% more requests, notes more often out of date.
- **Pauses between actions while driving an app** (helps only when the app responds at once and one tool call returns a screenshot after each action): add the "Put every action you can predict into one call." text to the prompt (`sonnet-5-6:126`). Result: nearly no pauses on basic simulated office tasks; leave it out when screens load slowly or each action has to be checked.
- **A reply comes back empty:** thinking counts toward output limit, so lower the level; at `max` it can use the limit, and at `high`/`xhigh` long coding occasionally reaches it (`sonnet-5-6:42`; remedy on `effort:337`).
- **A very long run ends without a final message** (context filled): Anthropic's remedy is harness compaction; how pi compacts a child is not run here. From the launching side, split the task and have results written to the output file as they settle (`sonnet-5-6:187`).

## Fable 5.2

For briefing a Fable 5.2 session in another Herdr pane; the models a child may run on are in `.pi/settings.json`. Sending a text to that session: `docs/agents/subagents.md`, "No waiting on another pane in the foreground". Where Anthropic's place is the system prompt, a text sent that way is not run here.

- **Ends a turn before the work is done** (lists what is left, offers to continue, or stops at an ordinary obstacle such as a timeout, more at `low`/`medium`): for agentic work at `low`/`medium`, Anthropic recommends the finish-work text without waiting for the symptom (`fable-5-2:41`). Add the "Finishing work" text to the system prompt as a starting point (`fable-5-2:49`). Result at `medium` with a version of it: about half as many sessions ended with unfinished work that could continue; endings listing what remains stayed. Price: about 30% more output tokens and fewer asks; keep your own confirmation step for risky or irreversible actions.
- **Asks for unnecessary approvals or holds routine work** (cautious instructions pile up in memory/notes/instruction files): no text. Delete notes/instructions whose reason no longer holds; name routine steps it may take; remove or narrow stop conditions; write "ask for approval before deleting files" where that is meant rather than "never"; name exact actions needing approval; approve by naming the action (`fable-5-2:152,72`).
- **Copies existing code where you wanted it restructured, or reports a problem and leaves it:** add `"You are the owner and long-term maintainer of this codebase, and its design is up to you."` (no place; `fable-5-2:78`). Result on small coding tasks: consolidated duplicated code in ~75% of runs vs under 10%; price: 70–80% more output tokens, unrequested changes/tests/docs, sometimes changed feature behavior; its summary can omit small changes, so read the diff.
- **Adds tests, docs or refactors nobody asked for:** Daniel's `~/.pi/agent/AGENTS.md:5` holds that ownership sentence (read 30 December 2026; how Pi passes the file is not run here). A scope rule does not cancel it: with "No drive-by refactors..." earlier it still consolidated duplicated code in more than half of runs. Leave the sentence out where code should change as little as possible (`fable-5-2:78`).
- **Starts more subagents than the task needs** (depends on harness; delegates readily where prompts invite it, and uses subagents to review at `xhigh`/`max`): first review lines telling it to delegate in system prompt, skills and agent files; then change the subagent tool's description (cost, when delegation is worth it, how to brief). At `high`, a longer cost-focused description roughly halved subagent count vs a shorter one (`fable-5-2:136`).
- **A final report or handoff is hard to follow:** its reader has not seen the tool calls or files. Fable 5.2 follows style rules closely, and a hard limit such as "one instruction per sentence, 20 words or fewer" makes prose choppy. Remove style rules no longer needed, then add the "Communicating clearly" system-prompt text (`fable-5-2:177`; style rules at `:174`). Result: reports less dense, fewer semicolons, shorter sentences on workflow tasks.
