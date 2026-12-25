# Departures from both apps: Driving a Harness

Area: ADR 0002, ADR 0003, ticket 5 "The contract between DM Bench and a harness" (points 1 to 14), ticket 17 "What the vendors' sign-in terms let DM Bench do" (points 1 to 3).
Paths are relative to the app's clone (`references/t3code` or `references/orca`). Nothing was run: everything was read in code or in a design note.

## 1. Count

(filled at the end)

## 2. The departures

(entries are collected under "Entries" while the work runs, then ordered here)

## 3. Follows both apps

(filled at the end)

## 4. No decision to compare

(filled at the end)

## 5. Corrections

(filled as found)

## 6. Not read, not found, unsure

(filled as found)

## Progress

Order of the record. "A2" means ADR 0002, "T5.3" means ticket 5 point 3, "T17" ticket 17.

- A2-1 / T17.1 Runs the unmodified harness, user signs in inside the harness, DM Bench never handles sign-in: open
- A2-2 / T5 carried over / T17 A Harness Adapter never reads, stores or forwards a credential: open
- A2-3 / T17 DM Bench never modifies a harness binary: open
- A2-4 / T17 DM Bench never removes one of a harness's sign-in methods: open
- A2-5 Subscription use is the route, not "API keys only": open
- T17.2 Scope: own use and open-source self-run app: open
- T17.3 No vendor asked for approval now: open
- T17 "Risk accepted knowingly": open
- A3 / T5.1a Own Harness Contract, not ACP: open
- A3 / T5.1b Each adapter speaks its vendor's own protocol (four routes): open
- A3 / T5.1c A harness moves to ACP when its vendor supports ACP natively: open
- A3 / T5.2a ACP part of the Antigravity adapter kept separate: open
- A3 / T5.2b Nothing built for a second ACP harness before one is added: open
- T5.3a Claude Code through the Agent SDK for TypeScript, pointed at the installed claude: open
- T5.3b The part that runs Harness Adapters runs on Node: open
- T5.4a Always the installed harness, never a copy DM Bench ships or installs: open
- T5.4b Each adapter states an oldest supported version and tells the user: open
- T5.4c A missing harness: say so and point to install instructions: open
- T5.5a The user's own setup loads as in the terminal: open
- T5.5b The adapter names the SDK's three setting sources itself: open
- A3 / T5.6a No code outside an adapter checks which harness is running: open
- T5.6b Capabilities declared, interface draws from them: open
- T5.6c Harness Options declared (name, kind, values, current), including model, thinking, permission mode: open
- T5.6d Slash Commands: only those that work when a program drives the harness: open
- T5.7a A feature gets its own Session Item only when a switch, list or plain row is not enough: open
- T5.7b Such an item is named by what it is, never by the harness: open
- A3 / T5.8a A missing feature is not rebuilt: open
- T5.8b Control hidden when the harness lacks the feature: open
- T5.8c Greyed out with a reason when it cannot be used right now: open
- T5.8d No notice for a left-out terminal feature; left-out commands not listed: open
- A3 / T5.8e A permission setting the harness does not enforce is never shown as if it did: open
- T5.9a Output not understood is shown as a plain collapsed row: open
- T5.9b The raw message is stored beside it, nothing dropped: open
- T5.10a The contract promises no prompt-and-answer pairs: open
- T5.10b A Turn start reports why it started: open
- T5.10c A Turn end reports how (done, interrupted, failed, usage limit): open
- T5.10d Session state: working (background included), waiting for user, idle: open
- T5.10e A message sent while the harness works is delivered immediately: open
- T5.11a Session Items open, update while streaming, close: open
- T5.11b Kind: user's message: open
- T5.11c Kind: assistant text: open
- T5.11d Kind: thinking: open
- T5.11e Kind: tool call with a kind, input, output: open
- T5.11f Kind: file change as a diff per file: open
- T5.11g Kind: Harness Request as a Session Item: open
- T5.11h Kind: todo list: open
- T5.11i Kind: proposed plan: open
- T5.11j Kind: subagent or background task with nested items: open
- T5.11k Kind: image in any message: open
- T5.11l Kind: checkpoint: open
- T5.11m Kind: usage (tokens per Turn, context fullness, account limits): open
- T5.11n Kind: Session title suggested by the harness: open
- T5.11o Kind: suggested next message: open
- T5.11p Kind: notice (error, retry, compaction, hook output): open
- T5.11q Kind: unknown row: open
- T5.12a Permission, question and plan approval share one channel: open
- T5.12b The harness waits until the request is answered: open
- T5.12c The request carries the answers the harness offers; the interface shows exactly those: open
- T5.12d A subagent's request arrives the same way, marked: open
- T5.12e DM Bench never answers a request by itself: open
- T5.13a Required commands (start, resume, send, interrupt, answer, change option, close): open
- T5.13b Reading the history back is required of every harness: open
- T5.13c Starting takes a list of MCP servers DM Bench supplies: open
- T5.14a Optional capabilities: fork, rewind, compact: open
- T5.14b Optional: stop a single subagent or background task: open
- T5.14c Optional: ask for usage on demand: open
- T5 "Left for later" and "Facts checked": open

## Entries

