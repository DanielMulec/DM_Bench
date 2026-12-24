# Own harness contract, each adapter speaks its harness's own protocol

DM Bench defines its own Harness Contract, and each Harness Adapter translates between that contract and the protocol its harness's vendor offers: the Agent SDK for Claude Code, the Agent Client Protocol (ACP) for Antigravity, RPC mode for Pi, the app server for Codex. We did not adopt ACP as the contract, because only Antigravity speaks it natively and it has no place for things the other harnesses carry. T3 Code and Orca route these four harnesses the same way, each under a shared event model of its own.

## Considered Options

- **ACP as the contract**: one open protocol for every harness, rejected. Claude Code, Codex and Pi reach ACP only through wrapper programs their vendors do not maintain, so DM Bench would see those harnesses only as far as a wrapper maps them. ACP version 1 has no field for Codex's sandbox level or Pi's branching history, Antigravity already adds non-standard fields for usage, and version 2 is in preview.

## Consequences

- A harness moves to ACP when its vendor supports ACP natively. Until then its adapter speaks the vendor's own protocol.
- The part of the Antigravity adapter that speaks ACP is kept separate from the Antigravity-specific part, so a later ACP harness such as GitHub Copilot can reuse it. Nothing is built for a second ACP harness before one is added.
- No code outside a Harness Adapter checks which harness is running. An adapter declares its Capabilities, Harness Options and Slash Commands, and the interface draws from those.
- A feature a harness lacks is shown as unavailable. Rebuilding one inside DM Bench is a separate decision per feature, and a permission setting the harness does not enforce is never shown as if it did.
- The Claude Code adapter uses Anthropic's Agent SDK for TypeScript, pointed at the user's installed `claude`, so the part of DM Bench that runs adapters runs on Node. The SDK and `claude -p` speak the same protocol, so leaving the SDK later changes only that adapter.
