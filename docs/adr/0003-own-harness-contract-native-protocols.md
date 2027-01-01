# Own Harness Contract, each Harness Adapter speaks its harness's own protocol

DM Bench defines its own Harness Contract, and each Harness Adapter speaks its vendor's native protocol rather than forcing every Harness through ACP. Only Antigravity speaks ACP natively; Claude Code, Codex and Pi reach it only through third-party wrappers, and ACP v1 lacks fields other Harnesses carry (such as Codex's sandbox level, Pi's branching history and Antigravity's usage). T3 Code and Orca route these Harnesses the same way under their own shared event models.

## Considered Options

- **ACP as the contract**: rejected because wrapper programs hide vendor capabilities and v2 is still in preview.

## Consequences

- A Harness moves to ACP only once its vendor ships native ACP support.
- Code outside a Harness Adapter never checks which Harness is running; it reads declared Capabilities, Harness Options and Slash Commands instead (enforced by `dm-bench/no-harness-name`).
- A permission setting a Harness does not enforce is never shown as if it did.
