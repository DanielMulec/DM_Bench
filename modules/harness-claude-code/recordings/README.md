# Recordings of the real Claude Code

The tests of the Claude Code Harness Adapter, and the Window's journeys through it, run without a signed-in Claude Code: each plays a recording of the real Claude Code where the Agent SDK would deliver its messages, so that the real Harness Adapter and everything above it run. The time between the lines of a recording passes on Effect's clock, which a test moves by hand, so no test waits on real time.

| Recording                  | What Claude Code was asked                                                                                                           | Covers                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `plain-text-answer.jsonl`  | an answer in Markdown with a heading, a bold phrase, a list, a table, a link and a line of HTML, with no tools                       | streamed text, Claude Code's copy of the user's message, thinking, a Turn that ends as completed                                          |
| `tool-calls.jsonl`         | to create a file with the Write tool, read a missing file with the Read tool and run `ls -a` with the Bash tool, one at a time       | thinking, a tool call Claude Code asks about, which a test denies, a tool call that fails, a tool call that runs, text between tool calls |
| `subagent.jsonl`           | to start one subagent with the Agent tool that runs `ls -a`, then answer with a TypeScript code block                                | a subagent's thinking, text and tool call inside the Turn, the subagent's end before the Turn's, code in an answer                        |
| `question-and-plan.jsonl`  | to ask the user a question with the AskUserQuestion tool, enter plan mode and present a plan for approval with the ExitPlanMode tool | a question to the user and a plan approval, both answered no, and the Turn going on to its end                                            |
| `second-turn.jsonl`        | to remember a code word, and in a second message, what the code word was                                                             | a second Turn that resumes the Harness Conversation of the first where it ended, and remembers it; usage totals                           |
| `failing-turn.jsonl`       | to reply with one word, with Claude Code not signed in                                                                               | a Turn that fails in Claude Code's own words, with the error message Claude Code makes up for a failed sign-in                            |
| `stopped-turn.jsonl`       | to write the numbers from one to three hundred as words, stopped by the user while the answer streamed; then whether it was stopped  | the interrupt, the answer Claude Code cut short, its result after a stop, and the next Turn resuming where Claude Code recorded the stop  |
| `permission-allowed.jsonl` | to create a file with the Write tool, which the user allowed                                                                         | a Harness Request for a permission, the Turn waiting on it, the tool running after the allow                                              |
| `permission-denied.jsonl`  | to make a folder outside the scratch folder with the Bash tool, which the user denied with words                                     | a Harness Request that names the path that made Claude Code ask, a denial with the user's words, and the Turn going on                    |
| `permission-stopped.jsonl` | to create a file with the Write tool, stopped by the user while the request waited                                                   | a stop while a request waits: Claude Code gives the request up, and the Turn ends as interrupted                                          |
| `subagent-requests.jsonl`  | to start two subagents at once that each create a file with the Write tool, each request allowed after it waited three seconds       | the requests of two subagents waiting at once, each answered on its own                                                                   |
| `conversation-gone.jsonl`  | to reply with one word; then, with the conversation's own file moved away, the same twice more                                       | a Turn whose Harness Conversation is gone: Claude Code refuses to start because the conversation to resume was not found, twice           |
| `usage-limit.jsonl`        | written by hand: to reply with one word, with the account at a usage limit                                                           | a rejected rate limit with its reset time, and the Turn that fails at it                                                                  |

## The form of a recording

One JSON object per line:

- `{"about": …}` first: the day it was made, the messages, the Model and the version of Claude Code; or, for a recording written by hand, `writtenByHand` with how and why, in place of the Model and the version. `pnpm check` fails on a recording that says neither or both.
- For each query, which is one Turn:
  - `{"query": …}`: the Harness Conversation the Harness Adapter resumed (`resume`) and where (`resumeSessionAt`), both null for a new one. A recording of one query on a new Harness Conversation may leave this line out.
  - `{"t": …, "in": …}` for each message the Harness Adapter handed to the Agent SDK.
  - `{"t": …, "out": …}` for each message the Agent SDK delivered, as it delivered it.
  - `{"t": …, "ask": …, "answer": …}` for each time Claude Code asked whether a tool may run, with what the request shows: the tool, its input, Claude Code's id of the tool call, the subagent's id when a subagent asked, and Claude Code's own sentence (`title`), reason (`decisionReason`) and blocked path when it gave them; and the Harness Adapter's answer.
  - `{"t": …, "answered": …}` where the Harness Adapter gave that answer, by the id of the tool call. An ask without this line was answered at once, as in the recordings made before DM Bench asked the user, or never, when its answer is null.
  - `{"t": …, "call": …}` for each call the Harness Adapter made to Claude Code while the query ran: `"interrupt"` when the user stopped the Turn.

`t` is the time in milliseconds since the query started. On playback, a query plays the recorded query that resumed the same Harness Conversation at the same place, and fails when the recording has none, so a test shows that a second Turn resumed the first. A recording takes each message handed in where it took one, fails when its text is not the recorded text, and puts that message's id in place of the recorded id, so that Claude Code's copy of the message lands on the Session Item the test sent. A test therefore sends the recorded messages, in their order. Where Claude Code asked about a tool, the recording asks the Harness Adapter the same and goes on playing; where it took the answer, it waits for the Harness Adapter's answer, which is the test's answer to the Harness Request, fails when it is not the recorded one (an allow for a deny, or the other way round), and puts the text of the answer in place of the recorded text in what Claude Code delivers after it. A test therefore gives the recorded answer, with words of its own if it likes, and the recording plays what Claude Code did after that answer. As Claude Code does, an interrupt gives up every ask still waiting for its answer. Where the recording holds a call, it waits until the Harness Adapter makes it, and then plays what Claude Code delivered after the call, timed from it; a test therefore makes the recorded calls, such as stopping the Turn, in their order. Beside giving up the asks that wait, a call the recording does not hold changes nothing in what it plays.

## Making a recording

On a Mac where `claude` is on the `PATH` and signed in, from `modules/harness-claude-code`:

```sh
pnpm run record <name> [--stop-first-turn] [--answer allow|deny|stop [--words "<words>"] [--answer-after <seconds>]] "<message>" ["<message>"…]
```

It runs the journey of the live check (`scripts/journey.ts`): a Host on a throwaway Data Folder with the real Harness Adapter, a Project for an empty throwaway folder, a Session and the messages, each sent once the Turn before has ended, with `--stop-first-turn` the first Turn stopped as the user stops it once its answer streams, with `--answer` each Harness Request allowed, denied with the `--words` given, or stopped as the user does, each after it waited `--answer-after` seconds when that is given, on the cheapest Model (`haiku`, unless `ANTHROPIC_MODEL` names another). The recorder sits between the Harness Adapter and the Agent SDK, so the options are the Harness Adapter's own, and it writes `recordings/<name>.jsonl`. A run spends a little of the subscription's usage.

What the recorder leaves out, because it tells about this Mac's installation or account and not about the scratch folder: the account's usage and limits (`rate_limit_event`), apart from a limit that rejects the account, which stops its Turn and of which it keeps only the status, the kind of limit and when it resets; the hooks that ran and the list of commands (`system/hook_*`, `system/commands_changed`), when the sign-in expires (`credential_expires_at`), and of Claude Code's first message (`system/init`) everything but the conversation's id, the folder, the Model, the permission mode, the version and the kind of sign-in. It also leaves out the streamed pieces of a tool call's input (`input_json_delta`), because a path can be cut in two between pieces and so escape the replacement; the whole input follows in the assistant message. The scratch folder's path becomes `/scratch/work`, also where Claude Code names its folder of the project after it (`-scratch-work`), the folder that holds it becomes `/scratch`, as where a tool reaches out of the scratch folder, a folder named in `CLAUDE_CONFIG_DIR` becomes `/Users/someone/.claude`, Claude Code's folder for temporary files, which holds the account's number, becomes `/tmp/claude-someone`, and the home folder `/Users/someone`. `src/scrubbing.ts` holds these rules, and `pnpm check` fails on a recording that still holds any of it or a path of the Mac it was made on.

`stopped-turn.jsonl` was made with:

```sh
pnpm run record stopped-turn --stop-first-turn "Write the numbers from one to three hundred as English words, one per line, and nothing else." "Did I stop you before you had finished? Reply with the single word yes or no."
```

The recordings of Harness Requests were made with:

```sh
pnpm run record permission-allowed --answer allow "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok."
pnpm run record permission-denied --answer deny --words "Do not make any folder." "Use the Bash tool once to run the command mkdir ../dm-bench-made-here and nothing else. If the call is denied, reply with the single word denied and what you were told."
pnpm run record permission-stopped --answer stop --answer-after 1 "Use the Write tool once to create the file notes.txt with the text hi. Then reply with the single word ok."
pnpm run record subagent-requests --answer allow --answer-after 3 "Start two subagents at once with two Agent tool calls in one message. The first subagent uses the Write tool to create the file a.txt with the text a. The second subagent uses the Write tool to create the file b.txt with the text b. When both have finished, reply with the single word done."
```

`conversation-gone.jsonl` was made with `--lose-conversation`, which moves the file in which Claude Code keeps the first Turn's conversation out of Claude Code's folders before the second message, into a throwaway folder that the run removes:

```sh
pnpm run record conversation-gone --lose-conversation "Reply with the single word ok." "Reply with the single word again." "Reply with the single word again."
```

`usage-limit.jsonl` is written by hand, from the types of the Agent SDK 0.3.357 and the lines of `failing-turn.jsonl`, because the account the recordings are made with has reached no usage limit: a rejected `rate_limit_event` with its `resetsAt`, the error message Claude Code makes up (`error: "rate_limit"`), and its error result. Claude Code's words in it are made up; a real usage limit was not run. Write it again by hand when the Agent SDK's types for these messages change.

`tool-calls.jsonl` was made while DM Bench still answered no to every request by itself; a test denies its request, and the recording puts the words of the test's denial in place of the recorded refusal.

`failing-turn.jsonl` was made with Claude Code told to keep its own files in a new, empty folder, where it has no sign-in; this touches neither the sign-in of the Mac nor Claude Code's own files:

```sh
CLAUDE_CONFIG_DIR="$(cd "$(mktemp -d)" && pwd -P)" pnpm run record failing-turn "Reply with the single word ok."
```

Remove that folder afterwards.

In plan mode Claude Code writes its plan into `~/.claude/plans/` without asking, so a recording that enters plan mode leaves a file there; remove it after recording. `question-and-plan.jsonl` left one on 26 December 2026, which was removed.

After making a recording:

1. Read it through: it may hold only what Claude Code said about the scratch folder. Ask for nothing that brings other people's pages into it.
2. Run `pnpm check`. A test that reads the recording may need the new text, the new times or the new ids.
3. Add it to the table above.

When Claude Code changes the form of its messages, make the recordings again, and run the live check (`pnpm run live-check`, always on `haiku`) to find what the recordings do not show. The live check sends two messages in one Session and checks that Claude Code remembers the first, stops the Host while an answer streams and checks how the next start closes the Turn, stops a Turn as the user does and checks that it ends as interrupted, that no Claude Code process is left and that the next message goes on in the same conversation, and asks Claude Code to create a file with the Write tool, allows the request as the user does and checks that the file was written; after each run it checks that no Claude Code process is left. The request needs a Claude Code whose own settings do not already allow Write in a new folder; the recordings with Harness Requests need the same.
