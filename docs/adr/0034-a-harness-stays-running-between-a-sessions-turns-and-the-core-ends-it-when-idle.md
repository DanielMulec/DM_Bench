# A Harness stays running between a Session's Turns, and the Core ends it when idle

The stream that a Turn's start opens on a Harness Adapter stays open after the Turn, for every Harness, and the next message goes to it. The Core, not the Harness Adapter, decides when it ends: after a time without work, which is 30 minutes unless the user's setting says otherwise, on Stop, at the next message after a change of the Session's settings that the Harness Adapter says its stream cannot take, on delete, and when the Host stops. A running Turn, an open Harness Request and work the stream's end would kill, such as a Background Task, keep it without limit. We chose this because both apps work this way, each with one shared part that keeps every harness's process and ends it when idle: T3 Code's session manager and Orca's host (`references/t3code/apps/server/src/orchestration-v2/ProviderSessionManager.ts:105-108,760-806`, `references/orca/src/main/native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep.ts:22-23,276-286`, read, not run). A process that ends with its Turn starts every MCP server, hook and skill again for each message.

## Considered Options

- **One Harness process per Turn**, started for each message and resuming the Harness Conversation: worked from the first Turn on 26 December 2026, from [Spec 4: Seeing the work](https://github.com/DanielMulec/DM_Bench/issues/63) on, with an open Background Task keeping the process; dropped. It was never decided with Daniel, neither app does it, and its "about a second of start" was measured loading none of the user's settings; in Daniel's first Session with his own MCP servers each further message waited several seconds.
- **The Harness Adapter decides how long its process stays**: rejected. In both apps the shared part runs the timer and an adapter only says what keeps it, so the rule is the same for every harness and written once.
- **T3 Code's times**, 2 minutes and up to 8 while the conversation is viewed, with no setting (`references/t3code/apps/server/src/provider/Drivers/ClaudeDriver.ts:206-208`, read, not run): not taken. Daniel chose Orca's 30 minutes with its setting from 15 minutes to a day or never (`references/orca/src/shared/native-chat/settings/native-chat-idle-stop.ts:6-17`, read, not run), on 29 December 2026.
- **The Core knows whether a process serves one conversation or many**, as T3 Code's manager does by an adapter flag (`references/t3code/apps/server/src/orchestration-v2/Adapters/CodexAdapterSupport.ts:39-45`, read, not run): not taken. Orca hides that inside the adapter (`references/orca/src/main/codex/structured/acquisition/codex-structured-connection-opener.ts:69-71`, read, not run), as ADR 0003 asks: no code outside a Harness Adapter knows how its Harness is driven.
- **A limit on how many Harnesses stay, and starting one before the first message**: neither app has either, and DM Bench has neither.

## Consequences

- The Harness Contract's stream is per Session and outlives a Turn (ADR 0003). A Harness Adapter keeps its connection open until its stream ends, says which setting changes its stream can take, and holds its stream while work runs that the stream's end would kill.
- To the Core each Session has its stream and it names no process; an adapter whose Harness serves several conversations from one process shares that process inside itself.
- A Harness's memory is held for as long as the idle time says.
- What a running process read at its start stays in force until it ends: Claude Code's settings, MCP servers and program across an update, until a Turn with another Model after the program on disk changed, while no Background Task runs, as in T3 Code (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16382-16393`, read, not run).
- A message can meet a process that died while idle; it goes to a new process, a second time only when the first provably was never read (ADR 0025).
- A title is written into a Harness Conversation through the process that holds it.
- Quitting DM Bench ends every Harness, as in T3 Code. Orca hands some to a daemon of its own, which DM Bench does not have.
