# Brief: check what Daniel is about to be told about T3 Code and Orca in 14 questions

## Goal and reason

Daniel is planning DM Bench, his own desktop app for driving coding agents such as Claude Code without a terminal (repo `/Users/danielmulec/Projekte/DM_Bench`, planning only, no product code). Two existing apps of the same kind, T3 Code and Orca, are his yardstick. His rule: a proposal is what the two apps do; where they differ, what one does or what they share; only where his vision asks for something neither app has is the design free.

A research pass found 14 recorded decisions, on how later features of his vision are meant to fit the architecture, that follow neither app. A session has drafted one question per decision: what T3 Code does, what Orca does, and a proposal to keep the decision or change it to what the apps do. Daniel answers them today.

An earlier review found ten comparisons given to Daniel that were wrong or left out the hard part of what an app built. So before he sees these, an independent reader checks them. You are that reader for the questions named in your task message. The session that wrote the comparisons cannot judge its own work, and the research it used is unreviewed.

## What you read

- The questions: `/Users/danielmulec/Projekte/DM_Bench/references/snapshots/2026-12-26/leave-room-kept/rounds.md`. Read the head of the file and your questions. Each ends with a "Sources" line and a "Thin" line.
- The two apps' code: `/Users/danielmulec/Projekte/DM_Bench/references/t3code` and `/Users/danielmulec/Projekte/DM_Bench/references/orca`. Read, do not run. Design notes: `references/t3code/docs/internals/`, `references/orca/docs/`.
- The research the questions rest on, in the same folder as `rounds.md`: `research-leave-room.md` (part 2 has one entry per decision, named by the entry number in each question's title; part 6 says what it was unsure of). It is a lead: open the code a claim rests on.
- Daniel's vision, where a proposal cites it: `/Users/danielmulec/Projekte/DM_Bench/VISION.md`. For words you do not know: `/Users/danielmulec/Projekte/DM_Bench/GLOSSARY.md`. A Session is a thread or chat in the apps, a Harness is a provider or agent, the Host is the server or runtime, a Session Item is one entry of a conversation, a Module is a built-in part of DM Bench, a Plugin is a part a user adds.

## What to do

Report only; change nothing. For each of your questions, answer five things:

1. **Right or wrong.** Open every cited line. Does it say what the "T3 Code" and "Orca" lines tell Daniel? Quote the line where it differs. A citation a few lines off is not a finding; a claim the code does not support is.
2. **What was left out.** The part of what each app built on this point that the comparison does not mention and that would change how Daniel judges it: a second mechanism beside the one named, a default, a guard, a place where the app does do what DM Bench decided, a stated reason for doing it the app's way. This is the question that matters most. Look beyond the cited lines for it.
3. **The "Thin" line.** Answer each point it names from the code, with `path:line` and the decisive line quoted. Where the question says an app does not have something, search for it, name the searches, and say how firm the absence is.
4. **The two apps in the form Daniel asked for.** Two lines, "T3 Code: …" and "Orca: …", each a plain sentence or two with its `path:line`, and a third line "In common: …" stating what both do, or "Nothing in common on this point". Do not design anything for DM Bench.
5. **Where the proposal stands**: follows T3 Code, follows Orca, follows what they have in common, or follows neither. One line. Where the proposal says "keep" because the vision asks for something neither app has, say whether its statement of what the apps lack is fair, and whether the cited sentence of `VISION.md` asks for what the proposal says it asks for.

Mark what you conclude yourself as "inferred". Everything is "read, not run". Where the code cannot settle a point, say so and name what a run would have to show.

Search with `rg` inside one clone at a time, and give a search that could run long a time limit (`timeout 120 rg ...`): the machine is a fanless laptop that other agents share.

Daniel is not a programmer by trade and reads on a phone: plain sentences, no tables, explain a technical word you need.

## Done and return

Done when each of your questions has the five answers with evidence. Your last message is the whole report, because it is saved as the report file: one heading per question (`## Q<n>`), the five numbered answers under it, and at the end `## Not read` with what you did not open. Put the findings under answers 1 to 3 in full; keep 4 and 5 short. Where a question is right and complete as told, say so in one line under 1 and 2: that is a valid result.
