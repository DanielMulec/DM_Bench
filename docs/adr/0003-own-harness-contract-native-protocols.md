# Own Harness Contract, each Harness Adapter speaks its harness's own protocol

DM Bench defines its own Harness Contract, and each Harness Adapter translates between that contract and the protocol its harness's vendor offers: Claude Code's own JSON protocol, the Agent Client Protocol (ACP) for Antigravity, RPC mode for Pi, the app server for Codex. We did not adopt ACP as the contract, because only Antigravity speaks it natively and it has no place for things the other harnesses carry. T3 Code and Orca route these four harnesses the same way, each under a shared event model of its own.

## Considered Options

- **ACP as the contract**: one open protocol for every harness, rejected. Claude Code, Codex and Pi reach ACP only through wrapper programs their vendors do not maintain, so DM Bench would see those harnesses only as far as a wrapper maps them. ACP version 1 has no field for Codex's sandbox level or Pi's branching history, Antigravity already adds non-standard fields for usage, and version 2 is in preview.

## Consequences

- A harness moves to ACP when its vendor supports ACP natively. Until then its Harness Adapter speaks the vendor's own protocol.
- The part of Antigravity's Harness Adapter that speaks ACP is kept separate from the Antigravity-specific part, so a later ACP harness such as GitHub Copilot can reuse it. Nothing is built for a second ACP harness before one is added.
- No code outside a Harness Adapter checks which harness is running. A Harness Adapter declares its Capabilities, Harness Options and Slash Commands, and the interface draws from those.
- Whether DM Bench rebuilds a feature a harness lacks is a separate decision per feature. Fork and rewind are rebuilt where a Harness cannot do them, as T3 Code and Orca do: a fresh Harness Conversation gets a Handoff from the Session Record. This consequence first read "DM Bench does not imitate what a harness lacks"; Daniel dropped that sentence on 25 December 2026, in [Which decisions on driving a Harness and on the Session Record that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/28). A permission setting the harness does not enforce is never shown as if it did. What the interface shows for a missing feature is point 8 of the resolution of [The contract between DM Bench and a harness](https://github.com/DanielMulec/DM_Bench/issues/5).
