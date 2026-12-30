# Departures from T3 Code and Orca

Every place where DM Bench does what neither app does although at least one of them shows how. The rule, and what to do on finding one: `docs/agents/reference-parity.md`. What the apps do is read in their code under `references/` and not run, unless a line says otherwise.

A line is a **candidate** until both apps were read for it and Daniel has answered. Then it is **in force**, with his answer and its date, or it names the ticket that removes it and leaves this file when that ticket has merged.

## Candidates

Found on 29 December 2026 while the two apps were read for Spec: Warm Harness processes. It is older than that spec and left as it is by it. It is not checked further than the lines named, and does not have Daniel's answer.

- **"Stop all" above the message box is always offered and leaves the process running.** Built in Spec 4, which records it as Daniel's answer of 25 December 2026: background tasks with Stop for one and for all. Orca offers a "Stop all" for Claude Code only while work runs that it cannot list, and it then stops each listed task and ends the process (`references/orca/src/shared/agent-session/view/structured-session-background-tasks-view.ts:76-79`, `references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-background-stop.ts:64-67`). T3 Code has one Stop on the line of running work, which ends the process (`references/t3code/apps/web/src/components/chat/ThreadActivityBanners.tsx:375-382`). To check: whether his answer of 25 December asks for more than the Stop on each row, which both DM Bench and Orca have.

## The audit still to do

One pass over the five specs built so far and their code, by the method of [Which recorded decisions follow neither T3 Code nor Orca](https://github.com/DanielMulec/DM_Bench/issues/27), which listed the departures in the records of 25 December 2026 and could not see what was decided afterwards. Where to look first: every point a spec lists under "Decided with Daniel's proxy", under "Left out of this spec on purpose" and under "Set by this spec"; and each difference between the Harness Contract in code and point 13 of the resolution of [The contract between DM Bench and a harness](https://github.com/DanielMulec/DM_Bench/issues/5). It has no ticket yet.

## In force

- **In a Session's head too narrow for both, the Project's folder name is cut before the Session's title.** The title (`max-w-[calc(100%-4rem-0.75rem)] min-w-10 shrink-0 truncate`) keeps what the folder name (`max-w-[40%] min-w-16`) gives up: the folder name takes at most two fifths of the head and is cut first, to no less than 4rem, and the title is cut only after that, to no less than 2.5rem. The head keeps Variant A's order, the title and the folder name beside it (#10). T3 Code keeps its project's name whole and cuts the thread's title first, down to its `min-w-10 flex-1` slot, and cuts the project's name in the middle only after that (`references/t3code/apps/web/src/components/chat/ChatHeader.tsx:289-312,382`). Orca's chat pane head shows no Project name beside the title (`references/orca/src/renderer/src/components/native-chat/pane/actions/NativeChatPaneHeader.tsx:99-141`). Found by the QA of #88 (F5): at the Window's opening width of 1,100 px with the diff panel open, a long folder name crushed the title to "QA r…". Daniel's answer, 29 December 2026: yes, in this form. Shots 115 and 116, in Light and Dark.
