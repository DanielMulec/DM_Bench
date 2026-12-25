# A Core with Modules that never use each other

DM Bench is a Core with Modules on top of it. A Module is one workspace package that imports only the Core's public entry points and shared libraries and never another Module, and the Core names no Module outside one list per program. We chose this because the vision asks that changing, switching off or deleting one part cannot break another, and neither T3 Code nor Orca achieves that for its built-in parts. T3 Code's packages have listed entry points, and what a driver package may import is a written rule with no check (`references/t3code/docs/internals/03_providers.md:22-26`, read); one of its packages imports another (`references/t3code/packages/source-control-bitbucket-data-center/src/shared/icon.ts:1`, read), and the features inside its web app import each other freely. Orca's desktop features are folders in one package with several hundred import links between them. Each app checks single boundaries, and neither has one rule for every built-in part.

## Considered Options

- **Folders in one package, with rules added where a boundary hurt**, as Orca has: rejected for the reason above.
- **Modules may use each other's public surface, with declared dependencies**: rejected. Switching one Module off would take those that depend on it with it. What two Modules need moves down into a shared library: the code editor is a library, used by both the editor Module and the Git Module.
- **The session view as part of the Core**: rejected. The Slots would then be built with nothing filling them, or added later when the second Module arrives. As the first Module, the session view proves the rule in vertical slice 1.
- **Our own parts behind the Plugin wall as well** (ADR 0011): rejected. Neither app does it for a part with a program: Orca ships two themes of its own as plugins, which are data only (`references/orca/resources/plugins/launch/bundled-plugins.json`, read). In Orca the wall costs about 100 MB for each running part.

## Consequences

- The Core owns Slots, named places that a Module fills. A view is shown because its Module filled a Slot, where T3 Code and Orca wire their built-in screens into the frame by name. For their harness drivers both apps keep a central list behind one common interface (`references/t3code/apps/server/src/provider/builtInDrivers.ts:31`, `references/orca/src/main/runtime/agent-session/installation/structured-agent-runtime-metadata.ts:194`, read), and both name some of those drivers again elsewhere. A Slot is created when a Module needs it; vertical slice 1 has one for a Harness and one for the view in the main area.
- A Harness Adapter is a Module in its own package from the first commit. A check fails when a Harness's name appears in code outside its Harness Adapter's package, apart from the list that registers the Harness Adapters, which makes the rule of ADR 0003 mechanical. T3 Code has the same package rule on paper, and its Claude, Codex and Antigravity adapters still sit inside its server.
- The import rules are checked mechanically on every commit.
- Moving something into a shared library is a deliberate step each time two Modules need the same thing. While DM Bench runs, a Module reaches another only through the Core.
- Each Module keeps its own data. The Core never reads it, and a Module reaches the Core's data only through the Core's public functions.
- Every Module can be switched off while DM Bench runs, except the ones it cannot work without. Its data stays, and its Session Items stay in the Session Record and show in a plain fallback form. The Host holds the switch, so it is the same on every Client (ADR 0005).
- What fills a Slot can therefore change while DM Bench runs, and the Core starts and works with any set of Modules, with none too.
- A Module's package holds all its halves: message shapes, the Host half, the Client's state and the components. The Phone App's screens live in the Phone App, grouped by Module, as the phone screens of T3 Code and Orca live in their phone apps; they use each Module's message shapes and state (ADR 0009).
