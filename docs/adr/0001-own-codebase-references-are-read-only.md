# Own codebase, with T3 Code and Orca as reading material only

T3 Code and Orca are MIT licensed and already cover much of the core of DM Bench: one host, several clients, many harnesses. We still build DM Bench from scratch and do not fork either or copy code from them. Daniel wants a codebase whose design we own completely, shaped by the whole vision (no terminal, editors, generative UI, organisations) and not by another product's history.

The clones under `references/` are read to learn how a problem was solved, and the solution is then written fresh for DM Bench.

## Considered Options

- **Fork T3 Code**: fastest route to a working multi-harness app, rejected because we would inherit its architecture, including parts DM Bench rules out, such as the built-in terminal.
- **Copy selected modules**: rejected for the same reason at smaller scale, and because copied code is code we did not design.
