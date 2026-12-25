# Departures from both apps: the Host, its Clients and running DM Bench during development

Read in the clones under `references/`: T3 Code at `fa1b6d7f`, Orca at `bcf5e20a`. Nothing was run.

## Progress

- ADR 0005 / issue 7 p1a: Host is its own program, Window is one more Client: open
- ADR 0005 / issue 7 p1b: small local channel for host-machine-only things: open
- ADR 0005 / issue 7 p2a: Shell starts the Host and stops it on quit: open
- ADR 0005 / issue 7 p2b: closing the Window leaves both running: open
- ADR 0005 / issue 7 p2c: Host never depends on a Window: open
- ADR 0005 / issue 7 p3a: Host holds everything shared: open
- issue 7 p3b: chosen Model held on the Host: open
- issue 7 p3c: follow-up messages wait on the Host: open
- ADR 0005 / issue 7 p4a: a device keeps three things: open
- ADR 0005 / issue 7 p4b: anything else is a copy the Host replaces: open
- ADR 0005 / issue 7 p5: shared state, not a mirrored screen: open
- ADR 0005 / issue 7 p6: only the Host changes anything: open
- issue 7 p7 (ADR 0008 consequence): numbered changes, catching up: open
- ADR 0005 / issue 7 p8: a repeated request is carried out once: open
- ADR 0005 / issue 7 p9a: first answer to a Harness Request wins: open
- ADR 0005 / issue 7 p9b: Host records which Client sent each message and answer: open
- ADR 0005 / issue 7 p10a: connection carries a version, Host says what it supports: open
- ADR 0005 / issue 7 p10b: messages are only ever extended: open
- ADR 0005 / issue 7 p11a: everything belongs to one Host, ids cannot collide: open
- ADR 0005 / issue 7 p11b: nothing else built for several Hosts: open
- ADR 0014 / issue 7 p12a: Host does its own Pairing; Tailscale is only a route: open
- ADR 0014 / issue 7 p12b: one-time Pairing Link, per-device revocable access: open
- ADR 0014 / issue 7 p13a: every request is checked, from slice 1: open
- ADR 0014 / issue 7 p13b: only full control exists for now: open
- ADR 0014 / issue 7 p14a: the Window is not exempt, gets access from the Shell: open
- ADR 0014 / issue 7 p14b: slice 1 Host reachable only from its own machine: open
- ADR 0008 a: Effect RPC as the protocol: open
- ADR 0008 b: one WebSocket, Effect's own JSON format: open
- ADR 0008 c: plain HTTP on the same port for large content: open
- issue 21 p1a: Installed Copy, agents start Development Copies beside it: open
- issue 21 p1b: Installed Copy stays until Daniel replaces it: open
- issue 21 p1c: Development Copy has own name, icon, data: open
- issue 21 p2a: Installed Copy starts by double-click: open
- issue 21 p2b: build, update, go back are scripts an agent runs: open
- issue 21 p3a: built on Daniel's Mac from main with version and commit: open
- issue 21 p3b: no download, no signing; releases and updater later: open
- issue 21 p4: new version takes effect on quit and reopen: open
- issue 21 p5: keep the one replaced copy, rebuild older ones: open
- issue 21 p6a: data not copied before a format change: open
- issue 21 p6b: older copy refuses newer data: open
- issue 21 p7a: Development Copy data inside its checkout: open
- issue 21 p7b: starts empty, real data only on request: open
- issue 21 p7c: code refuses to open the Installed Copy's data: open
- issue 21 p8: several Development Copies at once, free ports, from slice 1: open
- issue 21 p9: agent-started Development Copy stays hidden: open
- issue 21 p10: both copies share the harness's own files: open
- issue 21 p11: Git hooks in a worktree: open
- issue 21 p12: two rules for agents: open
- Correction: issue 4 sentence on Orca's window and process: open
- Corrections: app claims in ADR 0005, 0008, 0014: open
- Corrections: app claims in issue 7: open
- Corrections: app claims in issue 21: open

## 1. Count

(to fill)

## 2. The departures

(to fill)

## 3. Follows both apps

(to fill)

## 4. No decision to compare

(to fill)

## 5. Corrections

(to fill)

## 6. Not read, not found, unsure

(to fill)
