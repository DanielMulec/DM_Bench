# The Host is written with Effect

The Host is a TypeScript program on Node, written with the Effect framework, which is pinned at exactly 4.2.0. The recommendation was plain TypeScript, because Effect shapes every function and leaving it later means rewriting the Host. Daniel chose Effect knowing that; T3 Code builds its server and its clients on it.

## Considered Options

- **Plain TypeScript**, as Orca is written: the recommendation, for the reason above.
- **Bun or Deno as the runtime**: rejected. Codex's SDK names only Node, and Electron already contains Node (ADR 0007).

## Consequences

- 4.2.0 is the version T3 Code runs, with three patches of its own. One adds to `effect` an MCP extension Effect has not shipped yet and a key format, with two fields in Schema. One changes how the package that starts programs does so. One makes the test helper use Vite+'s test runner. None touches the runtime, RPC or atoms (`references/t3code/patches/`, read on 26 December 2026 by a scout and a reviewer, not run). DM Bench runs 4.2.0 as published, which Daniel kept on 26 December 2026. Moving to another version is a deliberate step.
- Message shapes are declared once with Effect's Schema and checked on both sides of the connection. zod stays only where the Claude Agent SDK asks for it.
- The Client's connection and state code is written with Effect too, because the connection is Effect RPC (ADR 0008). It is kept apart from the components, which are plain React, so the Phone App can reuse it (ADR 0009).
- The Host never uses Electron, so it can run without the Shell later (ADR 0005). Its Node version is the one Electron ships.
