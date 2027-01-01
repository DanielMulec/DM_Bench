# Plugin code runs outside the Host process and the interface's page

A Plugin is added by a user to a running DM Bench and is not our code. Its program part runs in a process of its own and its interface part in a sandboxed frame, and both reach DM Bench only through a declared door. We chose this because the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way, and we ran it on 24 December 2026 (Orca 1.4.299; evidence in `references/snapshots/2026-12-24/orca-plugin-probe/report.md`): plugins installed, reloaded and were removed without a restart; Orca stayed usable while a plugin's program was killed, threw or looped; a sandboxed panel had its fetch, WebSocket and image requests blocked and was refused three methods it called without declaring their capability.

## Considered Options

- **Plugin code loaded into the Host process**, as T3 Code loads its experimental Workflows: rejected. One endless loop or crash in a Plugin would be the Host's.
- **No Plugins, only Modules**: T3 Code closes pull requests that propose plugins. Rejected, because the vision asks for parts that install without a restart.

## Consequences

- The wall costs memory. In Orca each plugin program took about 110 MB and each open plugin panel about 90 MB.
- The wall protects DM Bench from a Plugin's failures, not the user's files from what a Plugin intends. Orca's approval screen says a plugin with a program has "Full access, like any app you install" and can read files, saved logins, SSH keys and the network; the program ran as a child of Orca's main process on Electron's Node (section 2 of the probe report; line 32 for the approval screen). What such a program can in fact reach was not run.
- A Plugin adds to DM Bench. An MCP server or a skill adds to a Harness, and DM Bench passes it on. A Plugin may bring an MCP server with it.
- The manifest, levels of trust, door functions and a store are not designed yet. What fills a Slot can change while DM Bench runs.
- One Orca fault to avoid: switching a plugin off waited about 45 seconds while Orca restarted that plugin's looping program (observed, probe report line 50, section 4; `references/orca/src/main/plugins/`, read, not run).
