# Recordings of the real Claude Code

The tests of the Claude Code Harness Adapter, and the Window's journeys through it, run without a signed-in Claude Code: each plays a recording of the real Claude Code where the Agent SDK would deliver its messages, so that the real Harness Adapter and everything above it run. The time between the lines of a recording passes on Effect's clock, which a test moves by hand, so no test waits on real time.

| Recording                 | What Claude Code was asked                                                                                     | Covers                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `plain-text-answer.jsonl` | an answer in Markdown with a heading, a bold phrase, a list, a table, a link and a line of HTML, with no tools | streamed text, Claude Code's copy of the user's message, thinking it passes over, a Turn that ends as completed |

## The form of a recording

One JSON object per line:

- `{"about": …}` first: the day it was made, the message, the Model and the version of Claude Code.
- `{"t": …, "in": …}` for each message the Harness Adapter handed to the Agent SDK.
- `{"t": …, "out": …}` for each message the Agent SDK delivered, as it delivered it.

`t` is the time in milliseconds since the query started. On playback, a recording takes each message handed in where it took one, fails when its text is not the recorded text, and puts that message's id in place of the recorded id, so that Claude Code's copy of the message lands on the Session Item the test sent. A test therefore sends the recorded message.

## Making a recording

On a Mac where `claude` is on the `PATH` and signed in, from `modules/harness-claude-code`:

```sh
pnpm run record <name> "<message>"
```

It runs the journey of the live check (`scripts/journey.ts`): a Host on a throwaway Data Folder with the real Harness Adapter, a Project for an empty throwaway folder, a Session and the message, on the cheapest Model (`haiku`, unless `ANTHROPIC_MODEL` names another). The recorder sits between the Harness Adapter and the Agent SDK, so the options are the Harness Adapter's own, and it writes `recordings/<name>.jsonl`. A run spends a little of the subscription's usage.

What the recorder leaves out, because it tells about this Mac's installation or account and not about the scratch folder: the account's usage and limits (`rate_limit_event`), the hooks that ran and the list of commands (`system/hook_*`, `system/commands_changed`), and of Claude Code's first message (`system/init`) everything but the conversation's id, the folder, the Model, the permission mode, the version and the kind of sign-in. The scratch folder's path becomes `/scratch/work` and the home folder `/Users/someone`.

After making a recording:

1. Read it through: it may hold only what Claude Code said about the scratch folder. Ask for nothing that brings other people's pages into it.
2. Run `pnpm check`. A test that reads the recording may need the new text, the new times or the new ids.
3. Add it to the table above.

When Claude Code changes the form of its messages, make the recordings again, and run the live check (`pnpm run live-check`, always on `haiku`) to find what the recordings do not show.
