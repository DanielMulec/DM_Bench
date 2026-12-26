# The Host is its own program and the Window is one more Client

The Host is a program of its own that runs the Harnesses and holds everything shared. Every Client reaches it over one connection, the Window on the same machine included, and no Client has a private path for anything about a Project, a Session or a Harness. We chose this because the phone and the browser come after the Window and must not end up on a second, weaker path. T3 Code is built this way: "The desktop app bundles a server, but its renderer follows the same boundary" (`references/t3code/docs/internals/01_architecture.md:5-6`, read, not run). Orca hosts the logic in its desktop app's main process by default: its window reaches that logic over Electron's message channel and also has many channels of its own, and the same logic runs without a window as a server program, `orcad` (`references/orca/docs/ARCHITECTURE.md:5`, `:54`, `:58`, read, not run). Orca recorded a bug from the window's own path, since fixed: a phone saw no terminal output, because the output reached the window and not the path that feeds phones (`references/orca/mobile/terminal-output-streaming-findings.md:22-23`, read, not run).

## Considered Options

- **The host logic inside the desktop app, with channels of its own for the window**, as Orca does by default: less to build for a first vertical slice that has only a Window, rejected for the reason above. The research of [How T3 Code and Orca split host and clients, drive harnesses and store sessions](https://github.com/DanielMulec/DM_Bench/issues/4) has it that Orca now needs a CI check to keep its host logic free of Electron and is moving window-owned state into the host; that was not checked for this ADR.
- **A mirrored screen**, one reading of the vision's "everything that happens on the phone also happens on the MacBook": rejected. The Host would have to track what each screen shows, and two devices could not look at different Sessions. We read the sentence as shared state: what one Client does is done on the Host and shows live in every other Client.

## Consequences

- Only the Host changes shared state. A Client sends a request and shows what the Host reports back; the one thing it shows early is the user's own message, until the Host's copy replaces it. A request sent again after a reconnect is carried out once.
- A channel between the Window and the Shell carries only what exists on the Host machine alone, such as a folder picker or window controls.
- A device keeps three things: text typed and not sent, which Session is open and where it is scrolled, and its own look. The scroll position is kept for the run only and not between runs, as in T3 Code and Orca (point 18 of the resolution of [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20)). The Phone App also keeps messages sent while the Host was unreachable. Whatever else a device stores is a copy that the Host's version replaces.
- The first answer to a Harness Request wins. The Host records which Client sent each message and each answer.
- The Shell starts the Host and stops it on quit. The Host never depends on a Window, so running it alone as a background service is a later addition.
- A Host and a Client can be of different versions, so the connection carries a version.
- Every Project and Session belongs to one Host, with ids that cannot collide between Hosts. A Client can use several Hosts; how it files what it holds is ADR 0018.
- How a Client gets access to the Host, the Window included, is ADR 0014.
