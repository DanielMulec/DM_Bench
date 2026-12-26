# The Host is written with Effect

The Host is a TypeScript program on Node, written with the Effect framework, which is pinned at exactly 4.2.0. The recommendation was plain TypeScript, because Effect shapes every function and leaving it later means rewriting the Host. Daniel chose Effect knowing that; T3 Code builds its server and its clients on it.

## Considered Options

- **Plain TypeScript**, as Orca is written: the recommendation, for the reason above.
- **Bun or Deno as the runtime**: rejected. Codex's SDK names only Node, and Electron already contains Node (ADR 0007).

## Consequences

- 4.2.0 is the version T3 Code runs, with patches of its own to `effect`, `@effect/platform-node-shared` and `@effect/vitest` (`references/t3code/pnpm-workspace.yaml:279`, `:315` and `:327`, read on 26 December 2026). What the three change, and that DM Bench runs Effect without them, is in the resolution of [Which decisions on the stack and the mechanical checks that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/32), point 22. Moving to another version is a deliberate step.
- Message shapes are declared once with Effect's Schema and checked on both sides of the connection. zod stays only where the Claude Agent SDK asks for it.
- The Client's connection and state code is written with Effect too, because the connection is Effect RPC (ADR 0008). It is kept apart from the components, which are plain React, so the Phone App can reuse it (ADR 0009).
- The Host never uses Electron, so it can run without the Shell later (ADR 0005). Its Node version is the one Electron ships.
