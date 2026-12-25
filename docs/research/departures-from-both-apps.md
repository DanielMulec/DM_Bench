# Which recorded decisions follow neither T3 Code nor Orca

Research for [Which recorded decisions follow neither T3 Code nor Orca](https://github.com/DanielMulec/DM_Bench/issues/27), a ticket on the map [Way to the first usable vertical slice of DM Bench](https://github.com/DanielMulec/DM_Bench/issues/1), 25 December 2026.

## Why this exists

Daniel set a rule on 25 December 2026: "I do not only want to know how orca and t3code do things, I want all proposals to always be what t3code and orca do. And if they do things differently from one another, the proposal has to be a consensus". He agreed that the rule is also applied to what is already recorded: one pass lists the decisions, and he then decides each one.

While the pass ran he narrowed what it has to list: "Following t3code or orca only is not a departure, that was taken too literal from your predecessors". A departure is therefore a decision that follows neither app. The decisions that follow one app are listed at the end for reference, with nothing to decide.

## How it was done

- Seven `research-worker` agents with fresh contexts on `anthropic/claude-sonnet-5-6` at `high`, one area each. The pass was first started with `reviewer` agents on `openai/gpt-6.2-sol`, as the ticket's Question named them; Daniel asked for Sonnet 5.6 two minutes in, and those runs were stopped before they returned anything.
- Each worker read its ADRs, its tickets with their resolutions, `VISION.md`, and the clones of T3 Code (`fa1b6d7f`) and Orca (`bcf5e20a`) under `references/`. Neither app was run. Every statement about an app is read, not run.
- Each wrote one entry per ADR and per numbered point of a resolution, and split a point that holds several decisions. An entry says what DM Bench decided, what each app does with path, line and the line quoted, a class, and what the record gives as the reason.
- The seven reports are in [`departures-from-both-apps/`](departures-from-both-apps/), unchanged from how the workers left them. The briefs are kept locally under `references/snapshots/2026-12-25/departures/`.

**What was checked, and what was not.**

- **Every quote is at its cited line.** A script compared each quoted line in the seven reports with the file in the clone: 918 of 939 quoted citations matched. The other 21 it could not place (a file name without its folder, or a file of the same name in the other clone); the launching session opened those 21 and each stands.
- **The classes are the workers' judgement.** Whether a quoted line means what its entry says, and whether "nothing found" is right, was not checked beyond the entries named under "Lines opened by the launching session". Each report's part 6 names its close calls and the searches its absence claims rest on.
- **The numbers are fine-grained.** One ADR can appear as ten entries, and a single compiler setting counts as much as a boundary of the architecture. A count is no measure of weight.

**The classes.** `both`: both apps do in substance what DM Bench decided. `T3 Code only`, `Orca only`, `mix`: the decision does what one app does, or takes a part from each. `neither, solved differently`: both apps face the same problem and solve it another way. `neither, not in the apps`: neither app has the thing at all. `no decision to compare`: the point records a fact, hands something on, or is about how the work on this repo is done.

**The reasons.** "Daniel's own choice": the record quotes him. "A sentence of `VISION.md`". "An earlier decision". "Nothing recorded": the record gives no reason beyond the session's recommendation, which Daniel accepted.

Nothing in this file is a decision.

## The counts

429 entries in seven areas.

- **156 follow both apps.**
- **128 follow one app**: 73 T3 Code only, 54 Orca only, 1 a mix of the two.
- **114 follow neither app**: in 93 the apps solve the same thing another way, and 21 are about something neither app has.
- **31 hold no decision to compare.**

The 114 by reason: for 55 nothing is recorded beyond an accepted recommendation, 25 rest on a sentence of `VISION.md`, 22 on an earlier decision, and 12 are Daniel's own choice.

## What stands out

A selection by the launching session, to show what kinds of entry the 114 hold. It is no ranking, and the full list follows. "Entry" names the entry in the area's report.

### Four recorded reasons that named the apps, where the code shows something else

1. **Sign-in.** ADR 0002 and [What the vendors' sign-in terms let DM Bench do](https://github.com/DanielMulec/DM_Bench/issues/17), point 2, call running the unmodified harness without handling sign-in "the footing T3 Code and Orca stand on". Both apps run the vendors' own harness programs on the user's subscription, and both go further than DM Bench decided: each starts the harness's own login from its own screens (T3 Code `apps/server/src/provider/ClaudeAuth.ts:246`, Orca `src/main/claude-accounts/sign-in/claude-login-session.ts:72`), and each reads a sign-in token in places (T3 Code `apps/server/src/provider/claudeResetCredits.ts:201`, not on macOS; Orca `src/main/rate-limits/providers/claude/claude-oauth-credentials.ts:140`). The record's own reason for DM Bench's rule is `VISION.md`, line 114, and the vendors' terms. Report on driving a Harness, entries 1 and 2 and corrections 1 and 2.
2. **Answering a Harness Request.** [Which Claude Code features a program cannot reach are rebuilt in DM Bench](https://github.com/DanielMulec/DM_Bench/issues/18), point 7, records "DM Bench still never answers a Harness Request by itself", next to Daniel's words "like t3code and orca". Both apps answer requests themselves inside a permission mode the user picked (T3 Code `packages/provider-acp/src/server/adapter.ts:9162-9166`; Orca `src/main/claude/structured/permissions/claude-structured-inbound-control.ts:125-126`, where questions and plan approval are excepted). Report on rebuilt features, entries on points 7c and 7d; report on driving a Harness, entries 5 and 6.
3. **No copy of the data before a format change.** [Running DM Bench during development](https://github.com/DanielMulec/DM_Bench/issues/21), point 6, records Daniel's "We're gonna do as t3code and orca here". Orca copies its profile database before a migration and rotates backups (`src/main/persistence/profile-state/backup/profile-state-pre-migration-backup.ts:13`), and T3 Code's background service copies its database before it switches server versions (`docs/internals/07_server-updates.md:33-34`). The worker found no copy for an ordinary T3 Code desktop upgrade and none for Orca's chat database. Report on the Host and its Clients, entry 18.
4. **React Native "as T3 Code has".** ADR 0009 follows T3 Code's phone app. T3 Code's notes name a second phone client, `apps/mobile-nitro`, "the Nitro UI client that will supersede `apps/mobile`" (`docs/internals/18_client-parity.md:9`, opened), and its README says "React Native is not involved" (the worker's citation). This entry follows one app and is no departure; it is here because the record's statement about that app is incomplete. Report on the stack, entry D02 and correction C01.

### Nothing recorded beyond an accepted recommendation, and both apps do it another way

- **A missing harness is never installed, and a harness is never updated.** Both apps install a missing harness and offer an update. Driving a Harness, entries 3 and 23; rebuilt features, entry on "What a harness may change", point 11a.
- **A feature a harness lacks is not rebuilt.** Both rebuild fork and rewind for harnesses that have none, by starting a fresh conversation from their own record. Driving a Harness, entry 4; rebuilt features, entry on point 8d.
- **Permission modes.** The Harness alone enforces them, and vertical slice 1 shows Claude Code's own mode names. Both apps have one set of mode names of their own from the start and enforce a mode themselves where a harness cannot. Rebuilt features, entries on points 7d and 6a.
- **Project Trust.** DM Bench asks its own question and starts no Harness before a yes. T3 Code asks nothing; Orca trusts by default with a switch to turn that off. Rebuilt features, entries on "What a harness may change", points 1a, 1c and 2.
- **Antigravity's folder stays where it is.** Both apps give Antigravity a folder of their own. Rebuilt features, entry on point 9b.
- **A typed `/name` that is no declared Slash Command is held back.** Both apps pass it to the harness. Rebuilt features, entry on points 5a and 5b.
- **The sending Client shows only what the Host reports back.** Both apps show the user's own message at once and replace it when the Host confirms (T3 Code `apps/web/src/components/chat/optimisticUserMessages.ts:12`, Orca `src/shared/agent-session/view/structured-agent-session-message-projection.ts:40`, both opened). The Host and its Clients, entry 8.
- **Nothing is built for a Client that knows several Hosts, and only full control exists.** Both apps built several Hosts in one Client and a narrower kind of access. The Host and its Clients, entries 4 and 9.
- **Usage, a suggested next message and a suggested title are Session Items.** In both apps they are fields beside the items. Driving a Harness, entries 15, 18 and 19.
- **A Module's package holds all its halves.** Both apps split by layer: message shapes, Host code, shared Client logic and screens each in their own place. Modules, entry D8.

### Already taken up by open tickets

- **Catching up never changes a finished item, and reading history back is required of every harness**: [What identifies a Session Item and what catching up may change](https://github.com/DanielMulec/DM_Bench/issues/25). Session Record, entry 3; driving a Harness, entry 11.
- **A returning Client sends only a number, and connection messages are only ever extended**: [How a Client opens a long Session and catches up](https://github.com/DanielMulec/DM_Bench/issues/26) holds the first; the second is entry 21 of the Host and its Clients.

### Where the vision asks for something neither app has

- **The Module rules of ADR 0010**: Modules that never use each other, a Core that names no Module, Slots, a switch for every Module, each Module's own data. The record's reason is `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app". Both apps let features import and call each other. Modules, entries D1 to D3, D6, D9, D10, D15 and D16.
- **Views and editors of a harness's own settings**: `VISION.md`, line 132. Rebuilt features, entries on point 12; leave-room, entry 21.

### Daniel's own choice

- Rewound Session Items stay in place, dimmed (Session Record, entry 11).
- The Installed Copy is built on his Mac without download or signing (the Host and its Clients, entries 3 and 11).
- No fake Harness Adapter in tests (leave-room, entries 24a and 24b). The worker notes that Orca's testing was not looked at when he chose, and that Orca uses stand-ins and blocks real agent programs in unit tests by default.
- Lint choices from his starting list (the stack, entries D10, D25, D26, D37, D50 and D51).

## The 114 that follow neither app

One line per entry: where it is recorded and what was decided, then whether the apps solve it another way or do not have it, and the reason on record. The order inside an area is the worker's estimate of how much of DM Bench would be built differently, largest first.

### Driving a Harness

13 entries. In full: [`harness-contract.md`](departures-from-both-apps/harness-contract.md), part 2.

- 1. ADR 0002 and ticket 17 "What the vendors' sign-in terms let DM Bench do", point 1: DM Bench never handles sign-in; the user signs in inside the harness itself. *The apps solve it another way; a sentence of `VISION.md`.*
- 2. ADR 0002, ticket 5 "Carried over from ADR 0002" and ticket 17: a Harness Adapter never reads, stores or forwards a credential. *The apps solve it another way; a sentence of `VISION.md`.*
- 3. Ticket 5, point 4: always the installed harness, never a copy DM Bench ships or installs. *The apps solve it another way; nothing recorded.*
- 4. ADR 0003 and ticket 5, point 8: a feature a harness lacks is not rebuilt inside DM Bench (rebuilding is a separate decision per feature). *The apps solve it another way; nothing recorded.*
- 5. Ticket 5, point 12: DM Bench never answers a request by itself; automatic approval is the harness's own permission mode. *The apps solve it another way; nothing recorded.*
- 6. ADR 0003 and ticket 5, point 8: a permission setting the harness does not enforce is never shown as if it did. *The apps solve it another way; nothing recorded.*
- 7. ADR 0003 and ticket 5, point 6: no code outside a Harness Adapter checks which harness is running. *The apps solve it another way; nothing recorded.*
- 11. Ticket 5, point 13: reading the history back is required of every harness. *The apps solve it another way; nothing recorded.*
- 15. Ticket 5, point 11: usage (tokens per Turn, how full the context is, account limits) is a Session Item. *The apps solve it another way; nothing recorded.*
- 16. Ticket 5, point 11: checkpoints exist where the harness can rewind files. *The apps solve it another way; nothing recorded.*
- 18. Ticket 5, point 11: a suggested next message is a Session Item. *The apps solve it another way; nothing recorded.*
- 19. Ticket 5, point 11: a Session title suggested by the harness is a Session Item. *The apps solve it another way; nothing recorded.*
- 23. Ticket 5, point 4: a missing harness is reported, with a pointer to the install instructions. *The apps solve it another way; an earlier decision.*

### The Session Record and the session view

2 entries. In full: [`session-record.md`](departures-from-both-apps/session-record.md), part 2.

- 3. ADR 0004 and "Who owns the session record", point 11: catching up never removes an item or changes a finished one. *The apps solve it another way; nothing recorded.*
- 11. "What the session view looks like", point 4: rewound Session Items stay in place, dimmed and labelled as rewound. *The apps solve it another way; Daniel's own choice.*

### The Host, its Clients and running DM Bench during development

14 entries. In full: [`host-clients.md`](departures-from-both-apps/host-clients.md), part 2.

- 3. Issue 21, point 3b: no download, no signing; releases with an updater come later. *The apps solve it another way; Daniel's own choice.*
- 4. ADR 0005 and issue 7, point 11b: nothing else is built for a Client that knows several Hosts. *The apps solve it another way; nothing recorded.*
- 7. ADR 0005 and issue 7, point 4b: whatever else a device stores is a copy that the Host's version replaces. *The apps solve it another way; nothing recorded.*
- 8. ADR 0005 and issue 7, point 6b: the Client that sent a request also shows only what the Host reports back. *The apps solve it another way; nothing recorded.*
- 9. ADR 0014 and issue 7, point 13b: only full control exists for now. *The apps solve it another way; nothing recorded.*
- 11. Issue 21, point 3a: the Installed Copy is built on Daniel's Mac from `main` by a script. *The apps solve it another way; Daniel's own choice.*
- 12. ADR 0005 and issue 7, point 2b: closing the Window leaves Shell and Host running. *The apps solve it another way; nothing recorded.*
- 14. Issue 21, point 2b: building, updating and going back are scripts an agent runs. *The apps solve it another way; a sentence of `VISION.md`.*
- 17. Issue 21, point 4b: the new version is swapped in at the next quit. *The apps solve it another way; nothing recorded.*
- 18. Issue 21, point 6a: the data is not copied before a new version changes its format. *The apps solve it another way; Daniel's own choice.*
- 19. Issue 7, point 7b: a returning Client sends only the last change number it saw. *The apps solve it another way; nothing recorded.*
- 21. ADR 0005 and issue 7, point 10b: messages on the connection are only ever extended. *The apps solve it another way; nothing recorded.*
- 23. Issue 21, point 7c: the code of a Development Copy refuses to open the Installed Copy's data, however it was started. *The apps solve it another way; nothing recorded.*
- 26. Issue 21, point 5: each update keeps the one copy it replaces, as "DM Bench (Previous)". *The apps solve it another way; a sentence of `VISION.md`.*

### The technology stack and the mechanical checks

23 entries. In full: [`stack-checks.md`](departures-from-both-apps/stack-checks.md), part 2.

- D10. "Mechanical checks" (issue 12), point 4: the lint base is Cloudflare's preset. *The apps solve it another way; Daniel's own choice.*
- D12. Issue 12, point 5 (part): `any` arriving from outside code is banned (the `no-unsafe-*` rules). *Not in the apps; nothing recorded.*
- D25. Issue 12, point 7 (part): cognitive complexity limit of 15 (how hard one function is to follow). *Not in the apps; Daniel's own choice.*
- D26. Issue 12, point 7 (part): cyclomatic complexity limit of 20 (how many paths through one function). *Not in the apps; Daniel's own choice.*
- D27. Issue 12, point 11 (part): dependency-cruiser (a separate import-checking tool) checks the Module rules; no lint import rules for them. *The apps solve it another way; an earlier decision.*
- D30. Issue 12, point 13 (also ADR 0010): a lint rule of our own fails a Harness's name outside its adapter. *The apps solve it another way; an earlier decision.*
- D31. Issue 12, point 14: `claude`, `codex`, `antigravity` and `copilot` are banned from the first commit, `pi` later. *Not in the apps; an earlier decision.*
- D32. Issue 12, point 5 (part): the `any` rules are switched off in test files and JavaScript files. *Not in the apps; nothing recorded.*
- D33. Issue 12, point 18 (part): the pre-commit hook runs its checks over the whole repo. *The apps solve it another way; nothing recorded.*
- D35. Issue 12, point 20: `pnpm check` runs everything, tests and knip included. *The apps solve it another way; nothing recorded.*
- D37. Issue 12, points 19 and 21: a `commit-msg` hook and CI reject a commit message that names no ticket. *The apps solve it another way; Daniel's own choice.*
- D39. Issue 8, point 3 (part): chat components come from shadcn's own "AI Elements". *The apps solve it another way; nothing recorded.*
- D42. Issue 12, point 17 (part): no end-to-end test of the Electron app at the start. *The apps solve it another way; nothing recorded.*
- D45. ADR 0006: Effect 4.2.0 is run as published, without patches. *The apps solve it another way; nothing recorded.*
- D48. Issue 12, "Left out": no size budgets. *The apps solve it another way; nothing recorded.*
- D49. Issue 12, "Left out": no rules on test quality. *The apps solve it another way; nothing recorded.*
- D50. Issue 12, point 6 (part): `react/no-danger` (no inserting raw HTML). *The apps solve it another way; Daniel's own choice.*
- D51. Issue 12, point 6 (part): `no-new-func` and `no-script-url` (no building code from text, no `javascript:` links). *Not in the apps; Daniel's own choice.*
- D55. Issue 12, point 9 (part): each switch-off comment gives its reason, by a line in `AGENTS.md`, not by a rule. *The apps solve it another way; nothing recorded.*
- D57. Issue 12, point 15 (part): import sorting and Tailwind class sorting are switched on. *Not in the apps; nothing recorded.*
- D58. Issue 12, point 15 (part): Markdown is left unformatted. *The apps solve it another way; nothing recorded.*
- D59. Issue 12, point 1 (part): the global `vp` installer (which manages Node and pnpm) is not used. *The apps solve it another way; nothing recorded.*
- D62. Issue 12, point 12: the check must fail when dependency-cruiser's compiler is missing. *Not in the apps; an earlier decision.*

### Modules, Plugins and how the Client holds its state

20 entries. In full: [`modules-plugins-state.md`](departures-from-both-apps/modules-plugins-state.md), part 2.

- D1. ADR 0010 and "What a module is", point 5: a Module never uses another Module; what two need moves down into a shared library (named departure, checked). *The apps solve it another way; a sentence of `VISION.md`.*
- D2. "What a module is", point 4, and ADR 0010, for all other Modules: a feature imports only the Core's public entry points and shared libraries. *The apps solve it another way; a sentence of `VISION.md`.*
- D3. ADR 0010 and "What a module is", point 1: DM Bench is a Core with Modules on top of it. *The apps solve it another way; a sentence of `VISION.md`.*
- D4. ADR 0012 and "What a module is", point 17: the device's own state is in atoms too, and there is no second state library (named departure, checked). *The apps solve it another way; an earlier decision.*
- D6. "What a module is", point 5 (last sentence), and ADR 0010: while DM Bench runs, a Module reaches another only through the Core. *The apps solve it another way; a sentence of `VISION.md`.*
- D8. "What a module is", point 3, ADR 0010 and ADR 0012: a Module's package holds all its halves (message shapes, Host half, Client state, screen components). *The apps solve it another way; nothing recorded.*
- D9. "What a module is", points 7 and 20 (main view), and ADR 0010: the frame has named places ("Slots") that a Module fills; the main view is one. *The apps solve it another way; a sentence of `VISION.md`.*
- D10. "What a module is", point 9, and ADR 0010: every Module can be switched off while DM Bench runs, except the ones it cannot work without. *The apps solve it another way; a sentence of `VISION.md`.*
- D14. "What a module is", points 2 and 19: the session view is a Module, and slice 1 has it and the Claude Code adapter as its two Modules. *The apps solve it another way; nothing recorded.*
- D15. "What a module is", point 8, and ADR 0010: each Module keeps its own data and the Core never reads it. *The apps solve it another way; a sentence of `VISION.md`.*
- D16. "What a module is", point 6: the Core never names a Module, except in one list per program. *The apps solve it another way; a sentence of `VISION.md`.*
- D22. "What a module is", point 11, and ADR 0010: a check fails when a Harness's name appears in code outside its adapter's package. *The apps solve it another way; an earlier decision.*
- D24. "What a module is", point 14: a Plugin fills the same Slots as a Module; there is one set of Slots. *The apps solve it another way; nothing recorded.*
- D25. ADR 0010: the Phone App's components later join each Module's package. *The apps solve it another way; an earlier decision.*
- D26. "What a module is", point 21, and ADR 0011: what fills a Slot can change while DM Bench runs, and the frame follows. *The apps solve it another way; an earlier decision.*
- D27. "What a module is", point 9, and ADR 0010: a switched-off Module's Session Items stay in the record and show in a plain fallback form. *The apps solve it another way; an earlier decision.*
- D28. "What a module is", point 23: a Session Item of a kind the Client does not know shows in a plain fallback form. *The apps solve it another way; an earlier decision.*
- D29. "What a module is", point 22: the Core starts and works with any set of Modules, and a test runs it with none. *Not in the apps; an earlier decision.*
- D30. ADR 0011: the window's plugin switch must not turn a full-access Plugin back on without the approval the command line asks for. *The apps solve it another way; nothing recorded.*
- D33. ADR 0011: switching a Plugin off must not wait while its looping program is being restarted. *The apps solve it another way; nothing recorded.*

### Rebuilt Claude Code features and what a Harness may change on the user's machine

25 entries. In full: [`rebuilt-features-machine.md`](departures-from-both-apps/rebuilt-features-machine.md), part 2.

- "Which Claude Code features", point 7c: DM Bench never answers a Harness Request by itself. *The apps solve it another way; nothing recorded.*
- "Which Claude Code features", point 7d: the Harness enforces the permission modes. *The apps solve it another way; nothing recorded.*
- "What a harness may change", point 1c: no Harness starts in a Project folder before a yes. *The apps solve it another way; nothing recorded.*
- "What a harness may change", point 1a: DM Bench asks its own Project Trust question, once, when a folder becomes a Project. *The apps solve it another way; nothing recorded.*
- "Which Claude Code features", point 12e: a view and editor of Claude Code's plugins. *Not in the apps; a sentence of `VISION.md`.*
- "Which Claude Code features", point 12b: a view and editor of Claude Code's list of permission rules. *Not in the apps; a sentence of `VISION.md`.*
- "Which Claude Code features", point 12c: a view and editor of Claude Code's hooks. *Not in the apps; a sentence of `VISION.md`.*
- "Which Claude Code features", point 12d: a view and editor of Claude Code's memory. *Not in the apps; a sentence of `VISION.md`.*
- "Which Claude Code features", point 12f: a view and editor of Claude Code's sandbox settings. *Not in the apps; a sentence of `VISION.md`.*
- "Which Claude Code features", point 12a: a view of Claude Code's status, after slice 1. *The apps solve it another way; a sentence of `VISION.md`.*
- "Which Claude Code features", point 5a and 5b: an unknown `/name` is checked before sending and held back, the same way for every Harness. *The apps solve it another way; nothing recorded.*
- "Which Claude Code features", point 8d: cutting the conversation back is each Harness's own; a Harness that cannot has no rewind. *The apps solve it another way; an earlier decision.*
- "What a harness may change", point 9b: Antigravity's folder stays where it is too (no `GEMINI_HOME`). *The apps solve it another way; nothing recorded.*
- "What a harness may change", point 10: DM Bench stays out of Antigravity's sign-in. *The apps solve it another way; an earlier decision.*
- "What a harness may change", point 2: "No" means no Session in that Project, the question comes again next time, and there is no reduced mode. *The apps solve it another way; nothing recorded.*
- "What a harness may change", point 11a: DM Bench never updates a Harness. *The apps solve it another way; nothing recorded.*
- "What a harness may change", point 12b: when Claude Code's conversation file is gone, DM Bench says the Session cannot be continued and names the setting. *The apps solve it another way; an earlier decision.*
- "What a harness may change", point 12c: later, DM Bench keeps its own copy of the Claude conversation through the Agent SDK's `sessionStore` option. *The apps solve it another way; nothing recorded.*
- "Which Claude Code features", point 6a: Claude Code's own permission mode is switched in DM Bench, as a Harness Option. *The apps solve it another way; nothing recorded.*
- "Which Claude Code features", point 11c: a browser of past workflow runs, after slice 1. *Not in the apps; nothing recorded.*
- "Which Claude Code features", point 16: export of a Session, low on the list. *Not in the apps; nothing recorded.*
- "What a harness may change", point 1b: the trust question names the folder's files that can run code. *Not in the apps; nothing recorded.*
- "What a harness may change", point 4: DM Bench asks once per Project and not again when the folder's files change. *Not in the apps; nothing recorded.*
- "What a harness may change", point 3: DM Bench asks once even where the Harness already trusts the folder. *Not in the apps; nothing recorded.*
- "What a harness may change", point 6c: Pi gets its `--approve` flag once you have given Project Trust. *The apps solve it another way; nothing recorded.*

### How the rest of the vision is meant to fit the architecture

17 entries. In full: [`leave-room.md`](departures-from-both-apps/leave-room.md), part 2.

- [21] Point 21: managing a Harness's own settings from DM Bench: the Harness Adapter reads and writes the settings files, as an operation it declares through a Capability. *Not in the apps; a sentence of `VISION.md`.*
- [4b] Point 4: the Session Record is the only source of usage figures. *The apps solve it another way; an earlier decision.*
- [7a] Point 7: the code editor on the phone is meant to be Monaco or CodeMirror 6 in a web view, chosen after a probe of both on the Pixel 6. *The apps solve it another way; a sentence of `VISION.md`.*
- [14] Point 14: a today view is a Module with a view. *The apps solve it another way; a sentence of `VISION.md`.*
- [15b] Point 15: skills are added once and supplied the same way. *The apps solve it another way; a sentence of `VISION.md`.*
- [9] Point 9: a mail bridge arrives as a Plugin whose program sends into a Session as an outside sender. *The apps solve it another way; a sentence of `VISION.md`.*
- [24a] Point 24: no fake Harness Adapter. *The apps solve it another way; Daniel's own choice.*
- [24b] Point 24: tests that need a Harness run the real Claude Code on Daniel's subscription, on his Mac only. *The apps solve it another way; Daniel's own choice.*
- [2b] Point 2: generative UI and a board inside a Session come from a Module that adds Session Items through the Core, with a Slot for who draws a kind added when first needed. *The apps solve it another way; an earlier decision.*
- [15c] Point 15: hooks are added once and supplied the same way. *The apps solve it another way; a sentence of `VISION.md`.*
- [10b] Point 10: in the Phone App a Plugin's interface is a web view. *Not in the apps; an earlier decision.*
- [1b] Point 1: the answer of a Session that another Session started arrives as a new Turn, never as a tool call that blocks. *The apps solve it another way; nothing recorded.*
- [4a] Point 4: each Turn's usage is stored as the Harness reports it, per Model and unsummed. *The apps solve it another way; a sentence of `VISION.md`.*
- [3a] Point 3: the Harness Contract is declared as data, with nothing in it that could not cross to another process. *The apps solve it another way; an earlier decision.*
- [2a] Point 2: the list of Session Item kinds is open, and a kind the Client does not know shows in a plain fallback form. *The apps solve it another way; an earlier decision.*
- [23e] Point 23: a Harness Adapter is handed a folder, never a Project. *The apps solve it another way; an earlier decision.*
- [23a] Point 23: vertical slice 1 checks that usage is stored as Claude Code reports it, per Model. *The apps solve it another way; an earlier decision.*

## Corrections to what the records say about the apps

Part 5 of each report lists the sentences in ADRs and resolutions that the code contradicts or completes. Three were waiting for this pass, and the launching session opened the lines behind each:

- **[How T3 Code and Orca split host and clients, drive harnesses and store sessions](https://github.com/DanielMulec/DM_Bench/issues/4)**, "the window shares the process and method dispatcher". Orca's window is a separate process that reaches the main process over Electron's channel (`docs/ARCHITECTURE.md:34-35`: "renderer --- preload", "preload -- Electron IPC --> main"). It does use the same dispatcher (`src/main/ipc/runtime.ts:143-152`). The same logic also runs without Electron: "The desktop app hosts a runtime, and so does the headless server (`orcad`)" (`docs/ARCHITECTURE.md:5`).
- **ADR 0012 and [What a module is and what keeps modules apart](https://github.com/DanielMulec/DM_Bench/issues/9)**, "that phone app uses atoms only". T3 Code's phone app has no second state library (`apps/mobile/package.json` lists no Zustand), and it keeps what one screen needs in React's own state: `apps/mobile/src/features/threads/ThreadFeed.tsx:1717`, "const [expanded, setExpanded] = useState(props.initiallyOpen);", and `useState` in about 300 of its files.
- **ADR 0009 and [The technology stack](https://github.com/DanielMulec/DM_Bench/issues/8)**, React Native "as T3 Code has". See point 4 under "What stands out".

All of them, by report: driving a Harness 7, the Session Record 7, the Host and its Clients 4 groups, the stack 11, Modules 7, rebuilt features 7, leave-room 9. The first two of the three above were applied on 25 December 2026: to the resolution of the research ticket on the two apps, and to ADR 0012 with the fact table of the Module ticket. Every other correction waits for the ticket that takes up its area.

## Lines opened by the launching session

Opened in the clones, beyond the script's comparison of every quote:

- T3 Code: `docs/internals/18_client-parity.md:1-30`; `AGENTS.md:51`, `:59` and `:119`; `apps/mobile/src/features/threads/ThreadFeed.tsx:1715-1718` and `:3764-3768`; `apps/web/src/components/chat/optimisticUserMessages.ts:10-14`; `apps/server/src/provider/builtInDrivers.ts:6` and `:31`; `apps/server/src/workflows/WorkflowRuntime.ts:189`; `docs/user/providers-acp.md:33-37`; `docs/internals/09_connection-runtime.md:9`; `package.json:6`, `:49`, `:52`, `:77` and `:79`; `pnpm-workspace.yaml:96`, `:315` and `:389`.
- Orca: `docs/ARCHITECTURE.md:1-8` and `:30-60`; `src/main/ipc/runtime.ts:140-155`; `src/shared/agent-session/view/structured-agent-session-message-projection.ts:38-41`; `src/main/bots/bot-tools-claude-check.ts:51-52`; `src/renderer/src/components/plugins/list/PluginsSettingsSection.tsx:257-260`; `src/shared/plugins/plugin-system-settings.ts:8-10`; `src/main/mcp-servers/mcp-host-list-launch.ts:1-3`.

## Not done

- Neither app was run.
- The classes were not reviewed by a second agent or a second vendor's model.
- The workers did not read the research branches behind the tickets, and most of each app's phone, relay and cloud code is unread; each report's part 6 says what its worker left out.
- ADR 0001 was left out: it is a rule for the work and no design.
- [What changes after the review of the decisions so far](https://github.com/DanielMulec/DM_Bench/issues/23) was left out: it was closed without an answer, so it holds no decision.

## For reference: the 128 that follow one app

By Daniel's word these are no departures. They are listed so that a later question can see which app a decision follows.

### Driving a Harness

11 entries. In full: [`harness-contract.md`](departures-from-both-apps/harness-contract.md), part 2.

- 8. Ticket 5, point 6: Harness Options (switch or choice list, with values and current value) carry model, thinking level, permission mode and one-harness settings alike. *Orca only.*
- 9. Ticket 5, point 10: a message sent while the harness works is delivered immediately. *T3 Code only.*
- 10. Ticket 5, point 12: permission, question and plan approval share one channel. *Orca only.*
- 12. ADR 0003 and ticket 5, point 1: a harness moves to ACP when its vendor supports ACP natively. *Orca only.*
- 13. Ticket 5, point 9 and point 11 ("unknown row"): harness output the adapter does not understand is shown as a plain, collapsed row. *Orca only.*
- 14. Ticket 5, point 9: the raw message is stored beside that row, and nothing is dropped. *Orca only.*
- 17. Ticket 5, point 11: a checkpoint is a Session Item. *T3 Code only.*
- 20. Ticket 5, point 11: the todo list is a kind of Session Item. *T3 Code only.*
- 21. Ticket 5, point 11: a tool call carries a kind (read, edit, run a command, search, web, other), its input and its output. *T3 Code only.*
- 22. Ticket 5, point 10: idle means nothing more is coming. *Orca only.*
- 24. Ticket 5, point 5: the Claude Code Harness Adapter names the SDK's three setting sources itself. *Orca only.*

### The Session Record and the session view

20 entries. In full: [`session-record.md`](departures-from-both-apps/session-record.md), part 2.

- 1. ADR 0004 and "Who owns the session record", point 11: catching up adds missing items and completes unfinished ones, matched by the Harness's own id, which every Session Item keeps. *Orca only.*
- 2. ADR 0004 and "Who owns the session record", point 11: DM Bench catches up by reading the history back when the Harness Conversation holds more than the record (terminal use while idle, a stop mid-Turn, an import). *Orca only.*
- 4. ADR 0004 and "Who owns the session record", point 4: a rewind removes nothing and marks the later Session Items as rewound. *T3 Code only.*
- 5. ADR 0004 and "Who owns the session record", point 4: a fork is a new Session with its own copy of the record up to the fork point. *Orca only.*
- 6. ADR 0013 and "Who owns the session record", point 7: a Session keeps every Harness Conversation it has used, and switching back resumes the earlier one. *T3 Code only.*
- 7. "What the session view looks like", point 5: the sidebar lists Projects with their Sessions underneath. *Orca only.*
- 8. "What the session view looks like", point 5: the changed files' diffs open in a panel on the right (not inline in the conversation). *T3 Code only.*
- 9. "What the session view looks like", point 5: a card under the answer lists the files the Turn changed. *Orca only.*
- 10. "What the session view looks like", point 2: a Harness Request takes the place of the message box, with the answers the Harness offers. *Orca only.*
- 12. ADR 0004 and "Who owns the session record", point 2: DM Bench assumes it is the only writer of a Harness Conversation and does not check this itself. *T3 Code only.*
- 13. ADR 0004, ADR 0013 and "Who owns the session record", point 12: when the Harness Conversation is gone, the Session stays readable and continues through a Handoff once Handoffs exist. *T3 Code only.*
- 14. ADR 0013 and "Who owns the session record", point 7: on switching back, DM Bench sends the Harness only the part of the Session it missed. *T3 Code only.*
- 15. "Who owns the session record", point 5: each Turn records its Harness, Model, options and usage. *T3 Code only.*
- 16. ADR 0004, "Consequences": nothing is ever removed from a Session Record. *T3 Code only.*
- 17. "Who owns the session record", point 5: messages, thinking, diffs and images are stored whole. *Orca only.*
- 18. ADR 0013 and "Who owns the session record", point 7: the Handoff is stored in the Session Record as sent. *T3 Code only.*
- 19. "What the session view looks like", point 5: the todo list is docked above the message box. *Orca only.*
- 20. "Who owns the session record", point 11: DM Bench marks where a Session was continued outside DM Bench. *Orca only.*
- 21. "Who owns the session record", point 5: raw harness messages are kept only for rows the Harness Adapter does not understand. *Orca only.*
- 22. "Who owns the session record", point 6: every message records through what it was sent (the Window, a named Remote, or the interface for agents). *Orca only.*

### The Host, its Clients and running DM Bench during development

13 entries. In full: [`host-clients.md`](departures-from-both-apps/host-clients.md), part 2.

- 1. ADR 0005 and issue 7, point 1a: the Host is its own program and the Window is one more Client. *T3 Code only.*
- 2. ADR 0008a: the connection speaks Effect RPC. *T3 Code only.*
- 5. ADR 0008b: every Client, the Window included, uses one WebSocket. *T3 Code only.*
- 6. ADR 0005 and issue 7, point 1b: a small local channel carries only what exists on the Host machine. *T3 Code only.*
- 10. ADR 0014 and issue 7, point 14a: the Window is not exempt from the access check. *T3 Code only.*
- 13. ADR 0005 and issue 7, point 2a: the Shell starts the Host and stops it on quit. *T3 Code only.*
- 15. ADR 0005 and issue 7, point 11a: every Project and Session belongs to exactly one Host. *T3 Code only.*
- 16. ADR 0008c: large content such as images travels over plain HTTP on the same port. *T3 Code only.*
- 20. ADR 0005 and issue 7, point 9b: the Host records which Client sent each message and each answer. *Orca only.*
- 22. Issue 21, point 7a: a Development Copy keeps its data inside its own checkout. *T3 Code only.*
- 24. Issue 21, point 7b: a Development Copy starts empty, and real data goes in only on request. *Orca only.*
- 25. Issue 21, point 8: several Development Copies run at once, each with its own ports and data, from vertical slice 1. *Orca only.*
- 27. Issue 21, point 9: a Development Copy an agent starts stays hidden. *Orca only.*

### The technology stack and the mechanical checks

43 entries. In full: [`stack-checks.md`](departures-from-both-apps/stack-checks.md), part 2.

- D01. ADR 0006 and "The technology stack" (issue 8), point 2: the Host is written with Effect. *T3 Code only.*
- D02. ADR 0009 and issue 8, point 10: the Phone App is a second interface in React Native. *T3 Code only.*
- D03. Issue 8, point 4 (also ADR 0006): the Client's connection and state code is written with Effect, apart from plain React components. *T3 Code only.*
- D04. Issue 8, point 11 (also ADR 0006 and 0009): the Phone App reuses the Client's connection and state code. *T3 Code only.*
- D05. Issue 8, points 1 and 5 (also ADR 0006): the Host is its own Node program, never uses Electron, and the Shell starts it as a separate process. *T3 Code only.*
- D06. Issue 8, point 6 (also ADR 0008): the connection speaks Effect RPC in its JSON format. *T3 Code only.*
- D07. ADR 0006: message shapes are declared once with Effect's Schema, checked on both sides; zod only where the Claude SDK asks. *T3 Code only.*
- D08. Issue 8, point 6: one WebSocket per Client. *T3 Code only.*
- D09. Issue 8, point 6 (also ADR 0008): large content such as images goes over plain HTTP on the same port. *T3 Code only.*
- D11. Issue 12, point 5 (part): explicit `any` is banned by a lint rule. *Orca only.*
- D13. Issue 12, point 5 (part): implicit `any` is banned by the compiler's `strict`. *T3 Code only.*
- D14. Issue 12, point 10 (part): `noUncheckedIndexedAccess` (reading a list item may give "nothing", and you must handle that). *T3 Code only.*
- D15. Issue 12, point 10 (part): `exactOptionalPropertyTypes` ("may be missing" is not the same as "set to nothing"). *T3 Code only.*
- D16. Issue 12, point 10 (part): `verbatimModuleSyntax` (imports of types must be marked as such). *T3 Code only.*
- D17. Issue 12, point 10 (part): `noImplicitOverride` (replacing an inherited method must be written out). *T3 Code only.*
- D18. Issue 12, point 10 (part): `erasableSyntaxOnly` (only TypeScript that can be deleted to leave plain JavaScript). *T3 Code only.*
- D19. Issue 12, point 10 (part): `noFallthroughCasesInSwitch` (one `switch` case may not run into the next). *Orca only.*
- D20. Issue 12, point 10 (part): `isolatedModules` (each file must be compilable on its own). *Orca only.*
- D21. Issue 12, point 8: Effect's own lint rules start at the `strict` preset, with exceptions for screen components and tests. *T3 Code only.*
- D22. Issue 12, point 2 (part): Effect's checks run in the same pass as the type check (`effect-tsgo vp check`). *T3 Code only.*
- D23. Issue 12, point 2 (part): types are checked with `tsrs` (a rewrite of the TypeScript compiler in Rust). *T3 Code only.*
- D24. Issue 12, point 1 (part): Vite+ is the one toolchain, pinned exactly. *T3 Code only.*
- D28. Issue 12, point 11 (part): packages have no "root export", so only listed entry points can be imported. *T3 Code only.*
- D29. Issue 12, point 11 (part): import cycles are forbidden. *Orca only.*
- D34. Issue 12, point 18 (part): the hook's lint includes type errors and Effect rules. *T3 Code only.*
- D36. Issue 12, point 21 (part): CI runs the full checks on every push, not only on pull requests. *T3 Code only.*
- D38. Issue 8, point 3 (part): shadcn/ui components on Base UI. *T3 Code only.*
- D40. Issue 8, point 12 (also ADR 0007 and 0009): a browser on a phone gets the web interface, which must work on a narrow touch screen. *T3 Code only.*
- D41. Issue 12, point 17 (part): component tests run in a real browser (Vitest Browser Mode with Playwright), added with the first test that needs a page. *T3 Code only.*
- D43. Issue 12, point 16 (part): `@effect/vitest` pinned at 4.2.0 for Host tests. *T3 Code only.*
- D44. ADR 0006 and issue 8, point 2: Effect is pinned at exactly 4.2.0. *T3 Code only.*
- D46. Issue 12, point 23: knip (finds unused code and packages) is in. *T3 Code only.*
- D47. Issue 12, "Left out until a /retro": no file-length limit. *T3 Code only.*
- D52. Issue 12, point 6 (part): `react/iframe-missing-sandbox` and `unicorn/require-post-message-target-origin`. *T3 Code only.*
- D53. Issue 12, point 9 (part): every rule is an error or off. *T3 Code only.*
- D54. Issue 12, point 9 (part): a switch-off comment that switches off nothing is an error. *T3 Code only.*
- D56. Issue 12, point 15 (part): the formatter (oxfmt) with its default style. *T3 Code only.*
- D60. Issue 12, point 2 (part): Microsoft's `tsc` is the fallback if `tsrs` gives trouble. *Orca only.*
- D61. Issue 12, point 3: a second type check covers the files lint ignores. *Orca only.*
- D63. Issue 12, point 24: pnpm refuses package versions younger than three days. *Orca only.*
- D64. Issue 12, point 21 (part): CI runs on GitHub's own Linux runner. *Orca only.*
- D65. Issue 12, point 25 (part): Dependabot alerts are on (GitHub warns about vulnerable packages). *Orca only.*
- D66. Issue 8, point 1 (part, also ADR 0006): the Host's Node version is the one Electron ships. *Orca only.*

### Modules, Plugins and how the Client holds its state

13 entries. In full: [`modules-plugins-state.md`](departures-from-both-apps/modules-plugins-state.md), part 2.

- D5. ADR 0012 and "What a module is", point 17: what the Host reports is held in Effect atoms. *T3 Code only.*
- D7. "What a module is", point 1, and ADR 0011 (rejected option "no Plugins, only Modules"): a user can add Plugins to a running DM Bench. *Orca only.*
- D11. ADR 0011 and "What a module is", point 13: a Plugin's program runs in a process of its own, never in the Host. *Orca only.*
- D12. ADR 0011 and "What a module is", point 13: a Plugin's screen part runs in a sandboxed frame, never in the interface's own page. *Orca only.*
- D13. ADR 0011 and "What a module is", point 13: both parts of a Plugin reach DM Bench only through a declared door. *Orca only.*
- D17. "What a module is", point 3, and ADR 0010: each Module is its own package with listed entry points. *T3 Code only.*
- D18. "What a module is", point 18: Core, shared libraries and Modules are separate packages from the first commit. *T3 Code only.*
- D19. ADR 0012 and "What a module is", point 17: the state code holds no React, so the Phone App reuses it. *T3 Code only.*
- D20. "What a module is", point 4, for Harness Adapters: an adapter imports only the Core's public entry points and shared libraries. *T3 Code only.*
- D21. "What a module is", points 10 and 2, and ADR 0010: the Claude Code adapter is its own package from the first commit. *T3 Code only.*
- D23. "What a module is", point 8, and ADR 0010: a Module reaches the Core's data only through the Core's public functions. *T3 Code only.*
- D31. "What a module is", point 15, and ADR 0011: a Plugin is a third kind of thing, and may bring an MCP server with it. *Orca only.*
- D32. "What a module is", point 12: room is left for a Plugin that brings a Harness, and it is not designed. *Orca only.*

### Rebuilt Claude Code features and what a Harness may change on the user's machine

13 entries. In full: [`rebuilt-features-machine.md`](departures-from-both-apps/rebuilt-features-machine.md), part 2.

- ADR 0015 and "What a harness may change on the user's machine", point 7: DM Bench never changes a Harness's own files by itself, only when your action names the write. *T3 Code only.*
- "What a harness may change", point 5b: a yes is also recorded in the Harness (for Claude Code in `~/.claude.json`). *Orca only.*
- "What a harness may change", point 6a: one Project Trust holds for every Harness, and each Harness Adapter carries it into its Harness. *Orca only.*
- "What a harness may change", point 5a: a Project Trust is kept in DM Bench's own data. *Orca only.*
- "What a harness may change", point 7, second sentence: what DM Bench supplies goes in per Harness Conversation through its start options. *T3 Code only.*
- "Which Claude Code features", point 12g: adding a folder to a Session. *T3 Code only.*
- "Which Claude Code features", point 11b: a pane of their own for background tasks, after slice 1. *T3 Code only.*
- "Which Claude Code features", point 17: agent teams are waited for. *T3 Code only.*
- "Which Claude Code features", point 1b: in vertical slice 1 nothing is sent by itself after a usage limit. *T3 Code only.*
- "Which Claude Code features", point 4: the id of a Session's Harness Conversation can be copied. *Orca only.*
- "What a harness may change", point 6b: Codex may record its own trust once you have given Project Trust. *Orca only.*
- "What a harness may change", point 5c: a "no" is recorded in no Harness. *Orca only.*
- "What a harness may change", point 14b: the Claude Code Harness Adapter names the setting sources itself (user, project, local). *Orca only.*

### How the rest of the vision is meant to fit the architecture

15 entries. In full: [`leave-room.md`](departures-from-both-apps/leave-room.md), part 2.

- [26] Point 26 (and ADR 0009): the Phone App is a second interface built in React Native, and Daniel keeps it. *T3 Code only.*
- [13a] Point 13: the Kanban board synced to GitHub and GitLab is built as a Module. *Orca only.*
- [17a] Point 17: files and Git go through the connection (ADR 0005). *T3 Code only.*
- [1a] Point 1: DM Bench hands its own tools to a running Harness, through the list of MCP servers supplied when a Harness Conversation starts. *T3 Code only.*
- [10a] Point 10: new interface options from a Plugin are a sandboxed frame in a Slot. *Orca only.*
- [22] Point 22: a Plugin store is only a way of finding and fetching; a Plugin installs into a running DM Bench wherever it comes from (ADR 0011). *Orca only.*
- [3c] Point 3: the cheapest later route for an added Harness is an ACP Harness added by configuration, through the separate ACP part. *T3 Code only.*
- [8a] Point 8: access can be given to something that is not a device, such as a bot or a Plugin, and is checked on every request; Pairing is widened for it later. *mix.*
- [11] Point 11: the Host holds which Plugins are on, so an organisation's policy can sit there. *Orca only.*
- [6b] Point 6: a Harness Conversation never changes folder. *Orca only.*
- [12b] Point 12: every message records its sender. *Orca only.*
- [20] Point 20: without Tailscale, the Host's own Pairing still holds on any route (ADR 0014). *Orca only.*
- [7b] Point 7: the fallback is a simpler editor on the phone, as Orca has. *Orca only.*
- [23d] Point 23: the Host never imports Electron, one line in the import rules. *Orca only.*
- [23b] Point 23: the Harness Contract is declared with Effect's Schema (a rule in the spec, no test). *T3 Code only.*

