# Plugin code runs outside the Host process and the interface's page

A Plugin is added by a user to a running DM Bench and is not our code. Its program part runs in a process of its own and its interface part in a sandboxed frame, and both reach DM Bench only through a declared door. We chose this because the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way, and we ran it (Orca 1.4.299, 24 December 2026; every Orca observation in this ADR is in `references/snapshots/2026-12-24/orca-plugin-probe/report.md`): plugins installed, reloaded and were removed without a restart, Orca stayed usable while a plugin's program was killed, threw an error or ran an endless loop, and a sandboxed panel had its fetch, WebSocket and image requests blocked and was refused the three methods it called without having declared their capability (section 8 of the report).

## Considered Options

- **Plugin code loaded into the Host process**, as T3 Code loads its experimental Workflows: rejected. One endless loop or crash in a Plugin would be the Host's.
- **No Plugins, only Modules**: T3 Code closes pull requests that propose plugins. Rejected, because the vision asks for parts that install without a restart.

## Consequences

- The wall costs memory. In Orca each plugin program took about 110 MB and each open plugin panel about 90 MB.
- The wall protects DM Bench from a Plugin's failures. It does not protect the user's files from what a Plugin intends. Orca tells its users as much: its approval screen for a plugin with a program reads "Full access, like any app you install" and "It can read your files, use your saved logins, SSH keys and the network" (`01-gui-approval-dialog-worker.png` in the probe folder), and the program ran as a child of Orca's main process on Electron's Node (section 2 of the report). What such a program can in fact reach was not run (`report.md:101`).
- A Plugin adds to DM Bench. An MCP server or a skill adds to a Harness, and DM Bench passes it on. A Plugin may bring an MCP server with it.
- The manifest, the levels of trust, the door's functions and a store are not designed yet, and vertical slice 1 builds nothing for Plugins. It keeps true that what fills a Slot can change while DM Bench runs.
- One fault seen in Orca is to be avoided when the door is designed: switching a plugin off waited about 45 seconds while Orca was restarting that plugin's looping program (observed, `report.md:50` of the probe). In Orca's code the switch waits in a line behind the reload that is restarting the program, through up to four start attempts (`references/orca/src/main/plugins/plugin-service.ts:157-181`, `references/orca/src/main/plugins/workers/worker-supervision/plugin-supervisor.ts:23-24`, read, not run).
- In Orca's code at the commit of the clone, every plugin frame on the desktop is an Electron `<webview>` with a session, a process and a storage area for each plugin, and the network is refused at that session; the plain `srcdoc` frame is what it uses with that switched off (`references/orca/docs/reference/plugin-isolated-frames.md:14-17`, `:27`, `:74-78`, read on 26 December 2026, not run).
- A Plugin's interface is not shown in the Phone App, as in Orca. Whether it ever is shown there is part of the Plugin contract (point 7 of the resolution of [Which leave-room verdicts that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/33)).
