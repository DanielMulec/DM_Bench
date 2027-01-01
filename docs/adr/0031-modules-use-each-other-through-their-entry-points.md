# Modules use each other through their entry points

DM Bench is a Core with Modules on top: each Module is a package with listed entry points, and the Core names no Module outside registering lists. Non-adapter Modules may import each other through entry points, while Harness Adapters stay strictly isolated. This replaced ADR 0010's total Module ban because it forced duplicate code and Core action relays (as in Spec 4's diff panel), while keeping changes or disabling one part from breaking another.

## Considered Options

- **Ban all Module imports** (ADR 0010): dropped after forcing duplication and Core relays.
- **Folders in one package** (Orca): rejected so entry points stay mechanically checked.
- **Session view in Core**: rejected; Slots would wait for a second Module.
- **Built-in parts as Plugins** (ADR 0011): rejected due to ~100 MB sandbox overhead per part.

## Consequences

- Entry-point imports, cycle checks, and the ban on Harness names outside adapter packages run on every commit.
- The Core owns Slots; non-essential Modules stay switchable at runtime (showing a soft message where used; unbuilt).
- Session Item kinds stay one Core list, so a switched-off Module's items degrade to plain tool calls.
- Module tables live in the Core's database (ADR 0032).
