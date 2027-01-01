# Reference parity: DM Bench does what T3 Code and Orca do

For the agent that writes a spec, tickets or a proposal, changes the Harness Contract, or answers a builder's or a planner's question in Daniel's place. How the two apps are read and run: `docs/agents/experiments.md`.

## The rule

Where T3 Code or Orca shows how a thing is done, DM Bench does it that way. This overrules everything else: scope, effort, the shape of an earlier spec, a simpler first version, and your own better idea.

- **Both apps do the same**: do that.
- **They differ**: do what one of them does, or what the two share. Following one of them is following the rule.
- **Neither has it, and the vision asks for it**: only here is the design free.
- **What an app does, never its words**: parity is of behaviour. The code, comments, prompts and interface texts are written fresh for DM Bench (ADR 0001); a control's label of up to four words may coincide. A spec, ticket or brief describes the behaviour, and where it quotes an app's text or code as a source, it says that DM Bench writes its own.
- **Where the app's paths go**: a path under `references/` with its lines stands in the ticket, the spec or `docs/departures.md`, never in a comment in the source, where a lint rule fails it.

Daniel set the rule on 25 December 2026; it stands in the Notes of [Way to the first usable vertical slice of DM Bench](https://github.com/DanielMulec/DM_Bench/issues/1), under "How a proposal is made". He tightened it on 29 December 2026, after one process per Turn had been built against both apps without his knowledge: never propose or build a departure where one of the apps shows how.

A **departure** is a decision that does what neither app does although at least one of them shows how.

## When following looks impossible

Stop and put it to Daniel. Give him three lines, what T3 Code does, what Orca does, and what stands in the way, each with its path and line. Go on when he has answered.

Only Daniel's own answer counts. An agent that answers for him elsewhere, such as his Proxy, passes this question on and waits. A spec or ticket that waits for such an answer carries the label `needs-info`, and gets `ready-for-agent` once the answer is in it, quoted with its date.

## Scope is no reason

"Nothing asks for it yet", "the smallest step", "it keeps the earlier specs as they are" and "that would be rework" decide when a part is built. They never decide how. A part may come in a later spec. A part that is built now in a way neither app has is a departure, whatever the reason, and "for now" does not make it something else.

## In every spec, and in a ticket that decides something its spec left open

A section **"Departures from T3 Code and Orca"**, placed before the implementation decisions. It says "None", followed by one line for each decision of the spec: what T3 Code does, what Orca does, and which of them the spec follows. [Spec: Warm Harness processes](https://github.com/DanielMulec/DM_Bench/issues/88) shows the form. The paths and lines behind those lines go where the spec keeps its other facts about the two apps.

"Decided with Daniel's Proxy" is written only over points that follow an app.

## The parity review before a spec is published

Every session that writes a spec with `/to-spec` runs it between the finished draft and publishing, also when Daniel's Proxy steers the session. Tickets are published after it.

- **Who**: the `spec-parity-reviewer` agent, in the background with a fresh context. `.pi/settings.json` pins it to `opencode-go/deepseek-v4.1-flash` at `max`.
- **What it gets**: the path of the draft and the paths of the reports on the two apps that the draft leans on. What it checks and returns is in its own file, `.pi/agents/spec-parity-reviewer.md`.
- **The gate**: Daniel, or his Proxy in his place. After each round, give the gate the findings, in short and with the path of the full review, and wait. The gate says which findings are fixed and, after the fixes, whether another round runs. Start no round by yourself.
- **A departure among the findings** is Daniel's alone to answer, as above; his Proxy passes it on.

## A number names its setup

A time or a size in a spec says what it was measured on. A measurement of a Harness that a decision leans on is taken with the user's own settings loaded: his MCP servers, hooks and skills. A throwaway `CLAUDE_CONFIG_DIR` has none of them, and "about a second of start" was measured that way while the real start took several.

- **In a spec's check before sign-off**: one run under the signed-in Claude Code with Daniel's own settings times the first and the second message of a Session. `docs/agents/installed-copy.md` has the steps under "Signed-in Claude Code on a fresh Data Folder".
- **"Not run by anyone yet"** in a spec names, for each line, the ticket that runs it.

## A change to the Harness Contract

Its ticket says how T3 Code's and Orca's contracts with their adapters do the same thing, with path and line. The contract once changed shape in a commit, from one conversation to one Turn, and no ticket had decided it.

## When you find a departure

Add it to `docs/departures.md` the same day, as a candidate, with what each app does and where DM Bench decided otherwise, and tell Daniel. Leave the code as it is until he has answered. The list is read at every `/retro`.
