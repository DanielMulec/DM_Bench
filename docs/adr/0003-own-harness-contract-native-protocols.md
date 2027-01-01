# Own Harness Contract, each Harness Adapter speaks its harness's own protocol

DM Bench defines its own Harness Contract, and each Harness Adapter translates between that contract and the protocol its vendor offers: Claude Code's own JSON protocol, the Agent Client Protocol (ACP) for Antigravity, RPC mode for Pi, and the app server for Codex. We did not adopt ACP as the contract: only Antigravity speaks it natively, and it has no place for things the other harnesses carry. T3 Code and Orca route these four harnesses the same way, each under a shared event model of its own.

## Considered Options

- **ACP as the contract**: rejected. Claude Code, Codex and Pi reach ACP only through wrapper programs their vendors do not maintain, so DM Bench would see them only as far as a wrapper maps them. ACP version 1 has no field for Codex's sandbox level or Pi's branching history, Antigravity adds non-standard fields for usage, and version 2 is in preview.

## Consequences

- A harness moves to ACP when its vendor supports ACP natively; until then its Harness Adapter speaks the vendor's own protocol.
- The Antigravity adapter keeps its ACP part separate from its Antigravity-specific part, so a later ACP harness such as GitHub Copilot can reuse it. Nothing is built for a second ACP harness before one is added.
- No code outside a Harness Adapter checks which harness is running. An adapter declares its Capabilities, Harness Options and Slash Commands, and the interface draws from those.
- Whether DM Bench rebuilds a feature a harness lacks is decided per feature (Daniel, 25 December 2026; [issue #28](https://github.com/DanielMulec/DM_Bench/issues/28)). A permission setting a harness does not enforce is never shown as if it did; what the interface shows for a missing feature is in [issue #5](https://github.com/DanielMulec/DM_Bench/issues/5).
