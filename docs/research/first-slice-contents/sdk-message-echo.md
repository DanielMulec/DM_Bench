# Report: does the Agent SDK tell a program that Claude Code took a message

## The answer in three sentences

Yes, but not by default and not in one single way. With the option `replay-user-messages` and a message id the program chose itself, Claude Code sends back a copy of the message (an "echo") carrying that same id, and with an id of the program's own it also sends small status notes (`queued`, `started`, `completed`, `cancelled`) even without that option. The echo comes roughly one second after the message goes in when Claude Code is idle, but only after the running task reaches its next step (17 seconds in our test) when the message goes in during a running task, while the `queued` note comes within a few milliseconds. When the program ends the process right after handing a message in, the stream carries only `queued` and then ends with no echo, no "dropped" note and no refusal, and Claude Code never saw that message. With neither the option nor an id of the program's own there is no echo and no note at all, so the program learns nothing before the answer (r02).

Evidence conventions: **observed** = shown by a stream in `streams/` (file:line, where line = the `n` field = physical line number); **read, not run** = path:line; **inferred** = my conclusion. All times are milliseconds from the stream's `t_ms`; "after hand-in" is measured from the `in` line of that message.

## Setup (observed)

- Claude Code 2.1.358; `@anthropic-ai/claude-agent-sdk` 0.3.358 (copy in `~/Projekte/dm-bench-scratch/session-view-capture/node_modules`, linked via `node_modules` into `~/Projekte/dm-bench-scratch/sdk-message-echo/`); Node v26.11.1 (ctl line 1 of every stream).
- Model asked for `haiku`; the init line reports `claude-haiku-5-5`, `apiKeySource:"none"` (subscription sign-in) (streams/r01-first-replay.jsonl:4).
- Claude Code's working folder: the empty `~/Projekte/dm-bench-scratch/sdk-message-echo/work-empty`; `settingSources: []`, `strictMcpConfig: true`, `permissionMode: default`, env `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Runs with `sleep 20` used `allowedTools: ["Bash(sleep 20)"]`. The streaming-input prompt is an async iterable of `{type:"user", message:{role:"user",content:…}, parent_tool_use_id:null, uuid?}`. `includePartialMessages` not set. `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` not set.
- 13 launches of the driver `run.mjs` (the brief allowed 12: r06 had to be repeated as r06b because the first run did not log the return value of `interrupt()`; I merged the planned "after close" try into r12 after r11 lost its tail. **One run over the limit**, by my own error; all cost a few tenths of a cent each by `total_cost_usd`).
- Stream files: `streams/r01…r12.jsonl`, each line `{n, t_ms, iso, dir, …}`; `dir:"in"` = the program handed the SDK a message, `"out"` = the SDK yielded a message, `"ctl"` = driver note. Driver: `run.mjs`; viewer: `show.py`.

## What Claude Code sends back (observed, summary of all runs)

Two separate kinds of proof appear on the stream:

1. **The echo**: a `type:"user"` line with `isReplay:true`, `session_id`, `parent_tool_use_id:null`, `timestamp`, a `uuid`, and `message.content` equal to what was handed in (e.g. streams/r03-ownuuid-replay.jsonl:8). Only with `extraArgs:{"replay-user-messages":null}` (r01 vs r02).
2. **`command_lifecycle` lines**: `{type:"command_lifecycle", command_uuid:<our uuid>, state:"queued"|"started"|"completed"|"cancelled", uuid, session_id, written_at}` (e.g. streams/r03-ownuuid-replay.jsonl:4,5,12). Only for messages handed in **with** a `uuid`; no flag needed (r04 has them and no echo; r01/r02 have none). The type `command_lifecycle` is **not named in `sdk.d.ts` 0.3.358** (read, not run: `grep command_uuid sdk.d.ts` finds nothing; the only mentions are prose at sdk.d.ts:5728, 5745). T3 Code reads it untyped (read, not run: `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5766-5773`, used at :11712-11745 and :13409; it also handles states `discarded` and `refused`, which I never saw).
3. Also: `user_message_uuid` / `user_message_uuids` on assistant lines and on the `result` (e.g. streams/r03-ownuuid-replay.jsonl:9, :10; r05-midturn.jsonl:22) when the message had a uuid. They tie the answer, not the arrival, to a message.

Timing table, ms after the message was handed in (computed from the streams; "—" = never appeared):

| run | message | queued | started | echo | completed / other |
|---|---|---|---|---|---|
| r01 flag, no uuid | — | none (no lifecycle without uuid) | | 1175 | |
| r02 no flag, no uuid | — | none | | **none** | |
| r03 flag + uuid | A | 372 | 375 | 1326 | 1441 |
| r04 no flag + uuid | A | 346 | 350 | **none** | 1158 |
| r05 mid-turn | A | 381 | 384 | 1454 | 23509 |
| r05 mid-turn | B (handed in at 5 s) | 4 | 17016 | 17014 | 18502 |
| r06 interrupt() | A | 71 | 72 | 1295 | cancelled 6038 |
| r06 interrupt() | B | 1 | 1038 | 1902 | completed 1912 |
| r06b interrupt() | A | 69 | 70 | 1290 | cancelled 5121 |
| r06b interrupt() | B | 3 | 121 | 719 | completed 732 |
| r07 close() | A | 76 | 76 | 1551 | (process ended) |
| r07 close() | B | 1 | **none** | **none** | **none** |
| r10 resumed | A | 409 | 412 | 1196 | 1217 |

## Q1. First message of a new conversation, with and without `replay-user-messages`

**Verdict: with the flag there is an echo line; without it there is none (observed). The echo is a `type:"user"` line with `isReplay:true`, a `session_id`, a `uuid` and a `timestamp`; it arrives about 1.2 s after hand-in, within 4 ms of the first assistant line (r01 l.6/7, r03 l.8/9, r05 l.8/9) and about 10 ms before the result.**
- r01 (flag, no own uuid): handed in at 2107 (l.3); init 2528 (l.4); a `rate_limit_event` 3209 (l.5); echo 3282 (l.6: `isReplay:true`, uuid `e3b34d26-…` minted by Claude Code, not by us); first assistant line 3282 (l.7); result 3291 (l.8). No `command_lifecycle` lines (the message had no uuid).
- r02 (no flag, no uuid): no user line anywhere, lines 5-7 are `rate_limit_event`, assistant, result (streams/r02-first-noreplay.jsonl:5-7). Nothing in the stream proves Claude Code took the message except the answer itself.
- r04 (no flag, with uuid): no echo, but `queued` (l.4, 346 ms after hand-in), `started` (l.5), assistant line with `user_message_uuid` = our uuid (l.8), `completed` (l.11).
- Order with a uuid and the flag (r03): `queued`(l.4) → `started`(l.5) → init(l.6) → echo(l.8) → assistant(l.9) → result(l.10) → `completed`(l.12). The init line arrived *after* the `queued` note (l.6 vs l.4). Inferred: the echo is released when Claude Code starts the answer (it is the first thing before the first assistant line in every single-message run), not when it takes the message.
- Read, not run: the file checkpointing page says the option is "Required to receive checkpoint UUIDs" (`references/snapshots/2026-12-24/claude-code-control/agent-sdk_file-checkpointing.md:98`); the CLI reference describes it as re-emitting "most user messages" for acknowledgment (`cli-reference.md:137`).
- Read, not run, what the apps do: Orca sets `extraArgs: { 'replay-user-messages': null }` (`references/orca/src/main/claude/structured/launch/claude-structured-launch-resolution.ts:73`), treats `type:user` with replay content and the right `session_id` as the echo (`references/orca/src/main/claude/structured/turns/claude-replay-turn-resolution.ts:40-57`), matches on `user_message_uuid`, then the echo's `uuid`, then (older CLIs) the content (`:60-140`), and calls a write "admitted" and waits for the echo ("Admit on write: an echo may wait for the current turn", `references/orca/src/main/claude/structured/dispatch/claude-structured-dispatch.ts:297`). T3 Code treats `isReplay` user frames as echoes (`ClaudeAdapter.ts:4824`) and reads steer acceptance from the `command_lifecycle` `started` state or from echoed uuids (`ClaudeAdapter.ts:11712-11722`). Both rely on what I observed in r03/r05.

## Q2. Can the program set the id?

**Verdict: yes. The echo carries our `uuid` unchanged and Claude Code's own conversation file stores the user line under it (observed). Without an own uuid Claude Code invents one and uses it for both echo and file.**
- r03: handed in `uuid 3a27bac3-b83c-4c6c-bbe6-bfed1ae5bbe9` (streams/r03-ownuuid-replay.jsonl:3); echo has the same `uuid` (l.8); `queued`/`started`/`completed` carry it as `command_uuid` (l.4,5,12). Same in r05, r06, r06b, r08, r10, r11 for every message.
- Conversation file `~/.claude/projects/-Users-danielmulec-Projekte-dm-bench-scratch-sdk-message-echo-work-empty/40a32c6c-1677-43ae-8fff-5e9fe57d5411.jsonl` line 5: `type:user`, `uuid:3a27bac3-…` = ours; lines 3-4 are `queue-operation enqueue`/`dequeue` with the text. Same for r04's file `712ee542-…jsonl` line 5 (`uuid 5f781a33-…`).
- No own uuid (r01): echo `uuid e3b34d26-…` equals the uuid of the stored user line in `06f77578-…jsonl` line 5 (observed). So with no uuid the program learns the id only from the echo.
- The `isReplay` echo's `timestamp` is not the arrival time in the stream: in r05 message B the echo `timestamp` is `11:17:16.252` (hand-in time) while the line arrived 17 s later (streams/r05-midturn.jsonl:15).

## Q3. A message handed in while a Turn runs

**Verdict: `queued` arrives at once (4 ms), the echo only when Claude Code takes the message up (17 s later, after the 20 s command had finished its step), and the message is taken into the running Turn, not as a new Turn (observed).**
- r05: A ("run `sleep 20`…") handed in at 114; `queued` 495, `started` 498, echo 1568 (l.8), Bash `task_started` 4696 (l.10). B handed in at 5115 (l.11); `queued` at 5119 (l.12). Nothing for B until the command finished: `task_notification completed` 22112 (l.13), tool_result user line 22120 (l.14: no `isReplay`, content `[tool_result]`), **echo of B at 22129** (l.15, `isReplay:true`, content "Also, when finished…"), then `started` for B at 22131 (l.16), thinking and assistant "second" (l.19-20), `completed` for B (l.21), **one single `result`** (l.22) with `num_turns:2`, `user_message_uuids:[A,B]`, `user_message_uuid`=A; `completed` for A (l.23) comes after B's.
- Conversation file of r05 (`69b78aee-…jsonl`): `queue-operation enqueue` of B at line 33, then a `queue-operation remove` with `reason:"absorbed_mid_turn"` and `commandUuid` = B at line 37 (observed).
- What marks the difference in the stream (inferred from r05 vs r06): "taken into the running Turn" = echo and `started` for B appear *before* a `result`, and one `result` lists both uuids; "new Turn after" (r06/r06b, see Q4) = a `result` for the first Turn comes first, then `started`+echo for B, then a second `result`.
- Read, not run: the `priority?: 'now'|'next'|'later'` field on user messages (`sdk.d.ts:7837`); T3 Code sends steers with `priority: "next"` (`ClaudeAdapter.ts:17711`). I did not try other priorities; the default (none given) was used.

## Q4. A message that is never taken

**Verdict: with `interrupt()` the message was not dropped: it survived and ran as a new Turn (the return value of `interrupt()` even names it in `still_queued`). With `close()` one second after hand-in the stream showed `queued` and then just ended: no echo, no `cancelled`, no refusal; after resuming, Claude Code did not know the message (observed).**
- r06 (interrupt()): B handed in at 5020 (l.11), `queued` 5021 (l.12), `interrupt()` called 6022 (l.13), returned 6042 (l.14). Then: `task_notification stopped` (l.15), tool_result "User rejected tool use" (l.16), "[Request interrupted by user for tool use]" (l.17), `result` with `terminal_reason:"aborted_tools"`, `is_error:true` (l.18), `command_lifecycle cancelled` for **A** (l.19), `started` for **B** (l.20), echo of B at 6922 (l.22), answer "noted" (l.24), `result` success (l.25), `completed` B (l.26).
- r06b (interrupt() 100 ms after B; return value logged): `interrupt()` resolved to `{"still_queued":["4745541d-…"]}` = B's uuid (streams/r06b-interrupt-receipt.jsonl:14). Then `cancelled` for A (l.19), `started` for B (l.20), `completed` B (l.25). B was echoed 719 ms after hand-in.
- After r06: resume (r08) asked "repeat the last secret word": answer `PINEAPPLE-17` (streams/r08-resume-after-interrupt.jsonl:8) – Claude Code had the message, because it ran.
- Read, not run: `interrupt()` takes no argument (`sdk.d.ts:3565`); the `cancel_queued` option exists on the control request (`sdk.d.ts:5728-5730`, advertised as capability `interrupt_cancel_queued_v1`, which this CLI lists in its init line, streams/r01-first-replay.jsonl:4) and `cancel_async_message` exists (`sdk.d.ts:4764`), but the SDK's `interrupt()` method does not expose them (inferred from the signature). I did not use them: only the three means the brief names were tried. So a real "interrupted and dropped by `interrupt()`" case was **not** produced.
- r07 (`close()` 1 s after B): B handed in 5022 (l.11), `queued` 5023 (l.12), `close()` 6024 (l.13), returned 6025 (l.14), stream ended 8027 (l.15). Nothing else for B: no echo, no `started`, no `cancelled`, no error. (The driver's `ctl` line `stream_ended` is the only end marker; the SDK iterator finished without throwing.)
- Resume after r07 (r09): asked the same question; answer begins `NONE` (streams/r09-resume-after-close.jsonl:11), i.e. Claude Code never got `MANGO-42`. The conversation file of r07 (`66fa3206-…jsonl`) holds the message only as `queue-operation enqueue` (line 33), no `dequeue`, no `remove`, no `user` line (observed). The killed Bash call was stored as a tool_result `Exit code 137 … cut off … while Claude Code was shutting down` (line 37). On the resume Claude Code also wrote one assistant line "No response requested." (line 50) before the new message was answered (observed in the file, not in the stream; inferred it comes from the half-finished turn).
- Inferred: in the SDK-level view an unconfirmed message is exactly "`queued` seen, nothing after". `queued` is therefore *not* proof the message will ever be read (r07 B) – only `started` or the echo are.
- Not run: ending the process by `abortController.abort()` (only `close()` was run), or by killing the `claude` process from outside.

## Q5. A resumed conversation

**Verdict: the echo has the same shape as in Q1 and carries our uuid; older messages are not replayed into the stream, so the only `isReplay` user line is the new one (observed).**
- r10: `resume: <session of r01>` (06f77578-…), flag set, new message with own uuid. Stream: `queued` (l.4), `started` (l.5), one echo (l.7: `isReplay:true`, `session_id` = the old session id, our new uuid), assistant (l.8), `result` (l.10), `completed` (l.12). The run has exactly one `isReplay` user line (counted over the file); the earlier message of r01 does not appear.
- r08 and r09 (resumes of the r06/r07 conversations): also one echo each (streams/r08-…:7, r09-…:9), no old messages. The session id stays the same (no fork), so a program can keep one `session_id`.
- Inferred: since an echo is `isReplay:true` on a fresh message and old messages are not replayed at all, `isReplay` alone does not tell "old" from "new" here; it never needs to in this version. A program that also receives *older* messages in some other case (e.g. `forkSession`, other options) was not tested.
- Also a note on `isReplay` lines that are not echoes of a handed-in message: none seen apart from the empty-message case in Q6 (it is still an echo of our message). Tool results come as `type:"user"` **without** `isReplay` and with array content (e.g. streams/r05-midturn.jsonl:14).

## Q6. A refusal

**Verdict: none found. No `refused` or `discarded` state, no error, ever appeared. The closest: a whitespace-only message gets no echo but an `informational` warning "Blank prompt — … nothing was sent to the model" and a `result` with `num_turns:0`, and a message pushed after `close()` simply vanishes without error (observed).**
- r11, empty string `""` with uuid: **taken**, not refused: `queued`/`started` (l.13,14), echo with content `"(no content)"` (l.16), the model answered "Your last message came through empty…" (l.18), `completed` (l.20).
- r11, whitespace `"   "` with uuid: `queued`/`started` (l.22,23), **no echo**, a `system/informational` line with `level:"warning"`, content "Blank prompt — the message was only whitespace, so nothing was sent to the model." (l.25), a `result` with `num_turns:0`, `user_message_uuid` = ours (l.26), then `completed` (l.27) – the note says "completed" although nothing ran. Inferred: a program that waits only for the echo would see "nothing" here and a program that treats `completed` as proof would be wrong.
- r12, message pushed into the input iterable **after `close()`**: no exception from the push (the push is an in-memory queue in my driver; the driver logged the hand-in at l.13 and no `push_threw` line exists), nothing came back in the stream, which had already ended at l.12 (streams/r12-after-close.jsonl:12-14). Inferred: the program must track closure itself.
- Read, not run: the SDK has a `refused_user_message_uuid` field on an API refusal banner (`sdk.d.ts:6772-6774`) and T3 Code handles the lifecycle states `cancelled`, `discarded`, `refused` (`ClaudeAdapter.ts:11740-11745`). Not triggered; I did not try to provoke a model-side (safety) refusal.

## Notes for the spec (inferred)

- "Confirmed" has two strengths: `queued` (Claude Code's queue has it – but r07 shows it can still be lost if the process ends) and `started`/echo (Claude Code is working on it or has folded it in). A program that sets its own uuid gets both without the option; the echo needs the option.
- Without an own uuid, matching an echo to a send relies on content or order (what Orca's fallback does, read, not run); with an own uuid the match is exact.
- `command_lifecycle` is untyped in the SDK 0.3.358; its states `queued/started/completed/cancelled` were observed; shape may change.

## Conversation files left on the machine

All under `~/.claude/projects/-Users-danielmulec-Projekte-dm-bench-scratch-sdk-message-echo-work-empty/` (10 files, mine only): `06f77578-01c2-40d3-9850-8ec76233f428.jsonl` (r01, r10), `2d24c94d-3716-4bc8-98ef-7b8fdb287cc8.jsonl` (r02), `40a32c6c-1677-43ae-8fff-5e9fe57d5411.jsonl` (r03), `712ee542-d951-4388-99e1-cc38a7c91812.jsonl` (r04), `69b78aee-9d5f-4901-b5dc-69f152b8d9c7.jsonl` (r05), `00db87ad-7ae0-4fa2-b4f6-8d89a6176f6a.jsonl` (r06, r08), `d902da65-34c2-4796-b083-8a55d9b5d2a1.jsonl` (r06b), `66fa3206-9838-49f5-b899-9be6a54c1dac.jsonl` (r07, r09), `576a9918-5ccf-4609-9689-12fd185fcff5.jsonl` (r11), `695959a7-50ab-4011-b07a-392ac293cae1.jsonl` (r12). Nothing else under `~/.claude` was changed by me. Scratch: `~/Projekte/dm-bench-scratch/sdk-message-echo/` (driver, `out/` streams, empty `work-empty/`, `node_modules` symlink).

## Not run / unverified

- `abortController.abort()` and killing the process from outside (only `close()`).
- `cancel_queued` / `cancel_async_message` (not exposed by `interrupt()`), so a message dropped by an interrupt was not produced.
- `priority: 'now'|'later'` on a user message; messages handed in without a uuid while a Turn runs; several messages in one burst (batching).
- A model-side refusal, a permission request while a message waits, `forkSession`, `includePartialMessages: true`, `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`.
- Other models than Haiku 5.5 and other CLI/SDK versions than 2.1.358/0.3.358. One run was made per case (no repeat), so timings are single samples.
