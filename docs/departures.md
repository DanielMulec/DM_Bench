# Departures from T3 Code and Orca

Every place where DM Bench does what neither app does although at least one of them shows how. The rule, and what to do on finding one: `docs/agents/reference-parity.md`. What the apps do is read in their code under `references/` and not run, unless a line says otherwise.

A line is a **candidate** until both apps were read for it and Daniel has answered. Then it is **in force**, with his answer and its date, or it names the ticket that removes it and leaves this file when that ticket has merged.

## Being removed

By the tickets of [Spec: Warm Harness processes](https://github.com/DanielMulec/DM_Bench/issues/88), which holds the paths and lines for what each app does. None of these was put to Daniel when it was built; he decided on 29 December 2026 that each goes.

- **A new Model or thinking level means a new process.** Both apps set them on the running process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16175-16182`, `references/orca/src/main/claude/structured/launch/claude-structured-options.ts:157-167`). Removed by [Model and thinking level change on the running process](https://github.com/DanielMulec/DM_Bench/issues/90).
- **Every picker is locked while a Turn runs.** Built in Spec 2. Orca keeps all four open and counts a pick from the next turn (`references/orca/src/renderer/src/components/native-chat/session/options/controls/NativeChatSessionOptionPickers.tsx:109-116`); T3 Code keeps the model's and the effort's open. Removed by [The pickers stay open while a Turn runs](https://github.com/DanielMulec/DM_Bench/issues/94).
- **A Stop of a Turn leaves its Background Tasks, and with them Claude Code's process, running.** Spec 4 took that for Orca's way. Orca's code says "a chat's Stop ends its session, background work included" (`references/orca/src/main/native-chat/agent-session-wire/operations/structured-agent-session-turns-cancel.ts:168-169`), and T3 Code interrupts and then closes the process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:17590-17599`). Removed by [Stop ends the Harness and its Background Tasks](https://github.com/DanielMulec/DM_Bench/issues/95).
- **A running process whose conversation went on in a terminal takes the next message.** T3 Code reads the end of the conversation's file when a turn starts and replaces the process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16319-16360`); Orca checks when the chat is shown (`references/orca/src/main/native-chat/agent-session-wire/host/structured-agent-session-idle-child-history-refresh.ts:51-173`). Removed by [A conversation that went on outside DM Bench](https://github.com/DanielMulec/DM_Bench/issues/96).
- **"Allow for this Session" is not offered on a permission request.** Spec 2 left it out because the rule died with the process at the Turn's end. Both apps offer it (`references/t3code/apps/web/src/components/chat/ComposerPendingApprovalActions.tsx:35-44`, `references/orca/src/main/claude/structured/journal/claude-structured-prompt-items.ts:19-28`). Removed by ["Allow for this Session" on a permission request](https://github.com/DanielMulec/DM_Bench/issues/97).

## Candidates

Found on 29 December 2026 while the two apps were read for Spec: Warm Harness processes. Each is older than that spec and left as it is by it. None is checked further than the lines named, and none has Daniel's answer.

- **A new process resumes the Harness Conversation at the place DM Bench saw last.** Built in Spec 1, "so that what came after, such as a cut answer, is left behind". Both apps let Claude Code resume at the conversation's end: Orca says "Claude owns where a resumed conversation continues; the stored leaf is Orca's bookkeeping" (`references/orca/src/main/claude/structured/launch/claude-structured-launch-resolution.ts:290-294`), and T3 Code names a place only after a rollback or to step back before trailing notes of an interrupt (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3556-3576`, `:1836-1863`). The effect: what was said in a terminal while no process of DM Bench ran is left behind by the next message from DM Bench. To check: how each app deals with a turn that was cut, which is what DM Bench's rule was built for.
- **"Stop all" above the message box is always offered and leaves the process running.** Built in Spec 4, which records it as Daniel's answer of 25 December 2026: background tasks with Stop for one and for all. Orca offers a "Stop all" for Claude Code only while work runs that it cannot list, and it then stops each listed task and ends the process (`references/orca/src/shared/agent-session/view/structured-session-background-tasks-view.ts:76-79`, `references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-background-stop.ts:64-67`). T3 Code has one Stop on the line of running work, which ends the process (`references/t3code/apps/web/src/components/chat/ThreadActivityBanners.tsx:375-382`). To check: whether his answer of 25 December asks for more than the Stop on each row, which both DM Bench and Orca have.

## The audit still to do

One pass over the five specs built so far and their code, by the method of [Which recorded decisions follow neither T3 Code nor Orca](https://github.com/DanielMulec/DM_Bench/issues/27), which listed the departures in the records of 25 December 2026 and could not see what was decided afterwards. Where to look first: every point a spec lists under "Decided with Daniel's proxy", under "Left out of this spec on purpose" and under "Set by this spec"; and each difference between the Harness Contract in code and point 13 of the resolution of [The contract between DM Bench and a harness](https://github.com/DanielMulec/DM_Bench/issues/5). It has no ticket yet.

## In force

None with Daniel's answer on record.
