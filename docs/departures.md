# Departures from T3 Code and Orca

Every place where DM Bench does what neither app does although at least one of them shows how. The rule, and what to do on finding one: `docs/agents/reference-parity.md`. What the apps do is read in their code under `references/` and not run, unless a line says otherwise.

A line is a **candidate** until both apps were read for it and Daniel has answered. Then it is **in force**, with his answer and its date, or it names the spec that removes it and leaves this file when that spec has merged.

## Being removed

By [Spec: Warm Harness processes](https://github.com/DanielMulec/DM_Bench/issues/88). None of the four was put to Daniel when it was built.

- **Claude Code's process ends with its Turn**, unless a Background Task is open. Built with the first Turn on 26 December 2026 and kept in [Spec 2: Control](https://github.com/DanielMulec/DM_Bench/issues/42), [Spec 3: Several Sessions](https://github.com/DanielMulec/DM_Bench/issues/52) and [Spec 4: Seeing the work](https://github.com/DanielMulec/DM_Bench/issues/63). T3 Code keeps the process and ends it after 2 minutes without work, 8 while the conversation is viewed (`references/t3code/apps/server/src/orchestration-v2/ProviderSessionManager.ts:105-108`, `references/t3code/apps/server/src/provider/Drivers/ClaudeDriver.ts:206-208`). Orca keeps it for 30 minutes, with a setting (`references/orca/src/shared/native-chat/settings/native-chat-idle-stop.ts:6-17`). Removed by [The second message goes to the process the first one started](https://github.com/DanielMulec/DM_Bench/issues/89).
- **A Permission Mode is set on the running process between two Turns.** Built in Spec 4. T3 Code starts a new process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4525-4534`, `:16394-16405`), and Orca replaces the process before the next send (`references/orca/src/main/native-chat/agent-session-wire/delivery/structured-agent-session-fresh-input-admission.ts:53-60`). Removed by the same ticket.
- **A change of the Model or the thinking level ends the idle process, and is refused while a Background Task is open.** Both apps set them on the running process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16175-16182`, `references/orca/src/main/claude/structured/launch/claude-structured-options.ts:157-167`). Removed by [Model and thinking level change on the running process](https://github.com/DanielMulec/DM_Bench/issues/90).
- **A title is written into a Harness Conversation only while the Session has no open stream.** Built in Spec 3 and Spec 4. T3 Code sets the title on the running process (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:17109`, read by a scout), and Orca sets it on the running process or appends it to the file (the report for Spec 3, kept locally under `references/snapshots/2026-12-27/several-sessions-orca/`). Removed by [A title reaches a conversation that a running process holds](https://github.com/DanielMulec/DM_Bench/issues/91).

## Candidates

Found on 29 December 2026 while the two apps were read for Spec: Warm Harness processes. None is checked further than the lines named, and none has Daniel's answer.

- **A Stop of a Turn leaves its Background Tasks, and with them Claude Code's process, running.** Spec 4 says: "Stop in the message box stops the Turn only, as in Orca. T3 Code's one Stop for background work ends Claude Code's process and every task with it." Orca's code and documentation read otherwise: "One rule for every agent: a chat's Stop ends its session, background work included; the next send resumes the conversation." (`references/orca/src/main/native-chat/agent-session-wire/operations/structured-agent-session-turns-cancel.ts:168-169`), and "Stop ends the turn. For Claude it ends the process, including background commands and subagents" (`references/orca/docs/site/content/docs/agents/native-chat.mdx:106`). T3 Code interrupts and then closes Claude Code's query (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:17590-17599`). Both apps also have a Stop for one task. To check: which Stop the report for Spec 4 read in Orca, and what Daniel's answer of 25 December 2026, "background tasks with Stop for one and for all", asks of the message box's Stop.
- **"Allow for this Session" is not offered on a permission request.** Spec 2 left it out because the rule died with the process at the Turn's end, and says of the apps: "T3 Code offers 'always allow this session' and a cancel beside allow and decline, and Orca the same" (read for that spec, not opened again). With a process that stays, the reason is gone.

## The audit still to do

One pass over the five specs built so far and their code, by the method of [Which recorded decisions follow neither T3 Code nor Orca](https://github.com/DanielMulec/DM_Bench/issues/27), which listed the departures in the records of 25 December 2026 and could not see what was decided afterwards. Where to look first: every point a spec lists under "Decided with Daniel's proxy", under "Left out of this spec on purpose" and under "Set by this spec"; and each difference between the Harness Contract in code and point 13 of the resolution of [The contract between DM Bench and a harness](https://github.com/DanielMulec/DM_Bench/issues/5). It has no ticket yet.

## In force

None with Daniel's answer on record.
