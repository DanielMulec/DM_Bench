# Plugin code runs outside the Host process and the interface's page

Third-party Plugins run their backend code in a separate OS process and their UI inside a sandboxed frame, reaching DM Bench only through a declared capability door. Because the Host runs Harnesses with the user's full access, a crashing, throwing or looping Plugin must not take down the Host or interface. Orca uses this isolation model and stays usable under those failures.

## Considered Options

- **In-process Plugins** (as T3 Code loads experimental Workflows): rejected because one crash or infinite loop brings down the Host.
- **No Plugins, only Modules** (T3 Code's stance): rejected because the vision requires parts that install without restarting.

## Consequences

- Isolation costs substantial memory (roughly 110 MB per plugin process and 90 MB per open panel in Orca).
- This is a fault-isolation wall, not a security sandbox: a Plugin's OS process still runs with the user's file, credential and network access.
