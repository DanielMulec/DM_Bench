# The Host is written with Effect

The Host is a TypeScript program on Node built with Effect, pinned at exactly `4.2.0` (without T3 Code's patches). Plain TypeScript was recommended because Effect shapes every function and replacing it later means rewriting the Host; Daniel chose Effect knowing that lock-in, matching T3 Code.

## Considered Options

- **Plain TypeScript** (as Orca uses): recommended to avoid framework lock-in, rejected by Daniel.
- **Bun or Deno**: rejected because Codex's SDK names only Node and Electron already ships Node.

## Consequences

- Effect is pinned because its RPC, SQL and atom modules are unstable; upgrading is a deliberate step.
- Shared wire shapes use Effect Schema (`zod` stays only where the Claude Agent SDK requires it).
- The Client's connection and state code also uses Effect, kept free of React so the Phone App can reuse it.
