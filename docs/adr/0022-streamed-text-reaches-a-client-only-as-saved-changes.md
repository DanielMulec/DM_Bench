# Streamed text reaches a Client only as saved changes

While a Harness streams text, the Host saves it in short steps, and each save is a numbered change of the Session (ADR 0020). A Client is sent text only from these saves, so what it shows is what the Session Record holds, and a Client that connects in the middle of an answer needs no second source. This covers the text of a message a Harness streams; the live output of a running command was not part of the question and is open in [What the first vertical slice contains and how it is cut into thin steps](https://github.com/DanielMulec/DM_Bench/issues/11). We chose this because T3 Code works this way: it delivers streamed text "at Markdown boundaries, at most every 400ms" in its default setting (`references/t3code/apps/server/src/orchestration-v2/assistantStreaming.ts:217`, read, not run), and each save is an ordinary numbered change (the scout's inference from `references/t3code/apps/server/src/orchestration-v2/RunExecutionService.ts:2285`, where the text that passed this filter is what gets saved).

## Considered Options

- **Live text beside the numbered changes, without a number of its own, and rarer saves**, as Orca has it (`references/orca/src/main/native-chat/agent-session-wire/journal-ingress/structured-agent-session-live-text-rows.ts:31`; for Claude Code a save after growth by 1,024 characters and to 1.5 times the size, `references/orca/src/main/native-chat/agent-session-wire/journal-ingress/streamed-text-checkpoint-gate.ts:1-2`; read, not run): rejected. It writes less, and a Client that connects in the middle then needs the saved row and the newer text the Host holds in memory.

## Consequences

- More writes while an answer streams. How often text is saved is set in the spec.
- A Client that catches up gets the whole Session Item as it is now. While live, the Host may send only the added piece to a Client it knows holds the text before it, as T3 Code does (`references/t3code/apps/server/src/orchestration-v2/ThreadStream.ts:314-321`, read, not run).
- A long answer makes many changes, so a Client that was away during one more often gets a fresh newest part (ADR 0019). For T3 Code this is the scout's inference.
