# Plugin code runs outside the Host process and the interface's page

A Plugin is added by a user to a running DM Bench and is not our code. Its program part runs in a process of its own and its interface part in a sandboxed frame, and both reach DM Bench only through a declared door. We chose this because the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way, and we ran it (Orca 1.4.299, 24 December 2026): plugins installed, reloaded and were removed without a restart, Orca stayed usable while a plugin's program was killed, threw an error or ran an endless loop, and a sandboxed panel had no network and was refused every method it had not declared.

## Considered Options

- **Plugin code loaded into the Host process**, as T3 Code loads its experimental Workflows: rejected. One endless loop or crash in a Plugin would be the Host's.
- **No Plugins, only Modules**: T3 Code closes pull requests that propose plugins. Rejected, because the vision asks for parts that install without a restart.

## Consequences

- A Plugin fills the same Slots as a Module (ADR 0010), from behind the wall: with a sandboxed frame, or with data the Core draws. Orca has two systems, named places for plugins and wiring by name for its built-in parts.
- The wall costs memory. In Orca each plugin program took about 110 MB and each open plugin panel about 90 MB.
- The wall protects DM Bench from a Plugin's failures. It does not protect the user's files from what a Plugin intends: in Orca a plugin's program runs with the user's full access once approved.
- A Plugin adds to DM Bench. An MCP server or a skill adds to a Harness, and DM Bench passes it on. A Plugin may bring an MCP server with it.
- The manifest, the levels of trust, the door's functions and a store are not designed yet, and slice 1 builds nothing for Plugins. It keeps true that what fills a Slot can change while DM Bench runs.
- Two faults seen in Orca are to be avoided when the door is designed: switching a plugin off waited about 45 seconds while Orca was restarting that plugin's looping program, and the switch in the window turned a full-access plugin back on without the approval the command line asked for.
