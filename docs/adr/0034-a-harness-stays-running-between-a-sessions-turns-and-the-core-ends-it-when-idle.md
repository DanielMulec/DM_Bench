# A Harness stays running between a Session's Turns, and the Core ends it when idle

A Harness Adapter stream stays open between Turns for the next message. The Core—not the adapter—ends it: on idle timeout (30 minutes default, configurable), Stop, an unapplicable setting change, delete, or Host shutdown. Running Turns, open Harness Requests, and held work (e.g. Background Tasks) keep it indefinitely. Both T3 Code and Orca keep warm streams to avoid reloading MCP servers, hooks, and skills on every message.

## Considered Options

- **Process per Turn**: dropped after real Sessions with MCP servers waited seconds per message.
- **Adapter-owned timers**: rejected so one rule covers every Harness.
- **T3 Code's fixed 2–8 min timeout**: rejected for Orca's configurable 30-min setting.
- **Core-visible multi-conversation flag** (T3 Code): rejected to keep ADR 0003; adapters hide sharing (Orca).
- **Process caps or pre-warming**: omitted; neither app has them.

## Consequences

- Harness Contract streams are per Session and outlive a Turn (ADR 0003); idle Claude Code processes hold ~145–220 MB each.
- Start-time settings, MCP servers, and binaries persist until stream end (or a Model change after a binary update with no Background Task running).
- Quitting ends every Harness process; unlike Orca, there is no daemon.
