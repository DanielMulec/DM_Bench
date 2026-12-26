# Recordings of the real Claude Code

The tests of the Claude Code Harness Adapter, and the Window's journeys through it, run without a signed-in Claude Code: each plays a recording of the real Claude Code where the Agent SDK would deliver its messages, so that the real Harness Adapter and everything above it run. The time between the lines of a recording passes on Effect's clock, which a test moves by hand, so no test waits on real time.

| Recording                 | What Claude Code was asked                                                                                                           | Covers                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plain-text-answer.jsonl` | an answer in Markdown with a heading, a bold phrase, a list, a table, a link and a line of HTML, with no tools                       | streamed text, Claude Code's copy of the user's message, thinking, a Turn that ends as completed                                                     |
| `tool-calls.jsonl`        | to create a file with the Write tool, read a missing file with the Read tool and run `ls -a` with the Bash tool, one at a time       | thinking, a tool call Claude Code asks about and the Harness Adapter refuses, a tool call that fails, a tool call that runs, text between tool calls |
| `subagent.jsonl`          | to start one subagent with the Agent tool that runs `ls -a`, then answer with a TypeScript code block                                | a subagent's thinking, text and tool call inside the Turn, the subagent's end before the Turn's, code in an answer                                   |
| `question-and-plan.jsonl` | to ask the user a question with the AskUserQuestion tool, enter plan mode and present a plan for approval with the ExitPlanMode tool | a question to the user and a plan approval, both refused, and the Turn going on to its end                                                           |
| `second-turn.jsonl`       | to remember a code word, and in a second message, what the code word was                                                             | a second Turn that resumes the Harness Conversation of the first where it ended, and remembers it; usage totals                                      |
| `failing-turn.jsonl`      | to reply with one word, with Claude Code not signed in                                                                               | a Turn that fails in Claude Code's own words, with the error message Claude Code makes up                                                            |
| `stopped-turn.jsonl`      | to write the numbers from one to three hundred as words, stopped by the user while the answer streamed; then whether it was stopped  | the interrupt, the answer Claude Code cut short, its result after a stop, and the next Turn resuming where Claude Code recorded the stop             |

## The form of a recording

One JSON object per line:

- `{"about": …}` first: the day it was made, the messages, the Model and the version of Claude Code.
- For each query, which is one Turn:
  - `{"query": …}`: the Harness Conversation the Harness Adapter resumed (`resume`) and where (`resumeSessionAt`), both null for a new one. A recording of one query on a new Harness Conversation may leave this line out.
  - `{"t": …, "in": …}` for each message the Harness Adapter handed to the Agent SDK.
  - `{"t": …, "out": …}` for each message the Agent SDK delivered, as it delivered it.
  - `{"t": …, "ask": …, "answer": …}` for each time Claude Code asked whether a tool may run, with the tool, its input and Claude Code's id of the tool call, and the Harness Adapter's answer.
  - `{"t": …, "call": …}` for each call the Harness Adapter made to Claude Code while the query ran: `"interrupt"` when the user stopped the Turn.

`t` is the time in milliseconds since the query started. On playback, a query plays the recorded query that resumed the same Harness Conversation at the same place, and fails when the recording has none, so a test shows that a second Turn resumed the first. A recording takes each message handed in where it took one, fails when its text is not the recorded text, and puts that message's id in place of the recorded id, so that Claude Code's copy of the message lands on the Session Item the test sent. A test therefore sends the recorded messages, in their order. Where Claude Code asked about a tool, the recording asks the Harness Adapter the same, fails when the answer is not the recorded one (an allow for a deny, or the other way round), and puts the text of the answer in place of the recorded text in what Claude Code delivers after it. Where the recording holds a call, it waits until the Harness Adapter makes it, fails when the Harness Adapter makes another, and then plays what Claude Code delivered after the call, timed from it; a test therefore makes the recorded calls, such as stopping the Turn, in their order. A call the recording does not hold changes nothing in what it plays.

## Making a recording

On a Mac where `claude` is on the `PATH` and signed in, from `modules/harness-claude-code`:

```sh
pnpm run record <name> [--stop-first-turn] "<message>" ["<message>"…]
```

It runs the journey of the live check (`scripts/journey.ts`): a Host on a throwaway Data Folder with the real Harness Adapter, a Project for an empty throwaway folder, a Session and the messages, each sent once the Turn before has ended, with `--stop-first-turn` the first Turn stopped as the user stops it once its answer streams, on the cheapest Model (`haiku`, unless `ANTHROPIC_MODEL` names another). The recorder sits between the Harness Adapter and the Agent SDK, so the options are the Harness Adapter's own, and it writes `recordings/<name>.jsonl`. A run spends a little of the subscription's usage.

What the recorder leaves out, because it tells about this Mac's installation or account and not about the scratch folder: the account's usage and limits (`rate_limit_event`), the hooks that ran and the list of commands (`system/hook_*`, `system/commands_changed`), when the sign-in expires (`credential_expires_at`), and of Claude Code's first message (`system/init`) everything but the conversation's id, the folder, the Model, the permission mode, the version and the kind of sign-in. It also leaves out the streamed pieces of a tool call's input (`input_json_delta`), because a path can be cut in two between pieces and so escape the replacement; the whole input follows in the assistant message. The scratch folder's path becomes `/scratch/work`, also where Claude Code names its folder of the project after it (`-scratch-work`), a folder named in `CLAUDE_CONFIG_DIR` becomes `/Users/someone/.claude`, Claude Code's folder for temporary files, which holds the account's number, becomes `/tmp/claude-someone`, and the home folder `/Users/someone`. `src/scrubbing.ts` holds these rules, and `pnpm check` fails on a recording that still holds any of it or a path of the Mac it was made on.

`stopped-turn.jsonl` was made with:

```sh
pnpm run record stopped-turn --stop-first-turn "Write the numbers from one to three hundred as English words, one per line, and nothing else." "Did I stop you before you had finished? Reply with the single word yes or no."
```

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

When Claude Code changes the form of its messages, make the recordings again, and run the live check (`pnpm run live-check`, always on `haiku`) to find what the recordings do not show. The live check sends two messages in one Session and checks that Claude Code remembers the first, stops the Host while an answer streams and checks how the next start closes the Turn, stops a Turn as the user does and checks that it ends as interrupted, that no Claude Code process is left and that the next message goes on in the same conversation, and asks Claude Code to create a file with the Write tool and checks that the call is refused and nothing is written; after each run it checks that no Claude Code process is left. The refusal needs a Claude Code whose own settings do not already allow Write in a new folder; the recordings with refused tool calls need the same.
