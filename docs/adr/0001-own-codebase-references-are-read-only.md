# Own codebase, with T3 Code and Orca as reading material only

T3 Code and Orca are MIT licensed and already solve much of DM Bench's core, but we build DM Bench from scratch and never fork either or copy code, comments, prompts or interface texts from them. We own the design so it fits the full vision (no terminal, editors, generative UI, organisations) rather than another product's history. `references/` is read to learn how a problem is solved, and the solution is written fresh for DM Bench; behavioural parity rules live in `docs/agents/reference-parity.md`.

## Considered Options

- **Fork T3 Code**: fastest route to a multi-harness app, rejected because we inherit its architecture, including parts DM Bench rules out such as a built-in terminal.
- **Copy selected modules**: rejected for the same reason at smaller scale.
