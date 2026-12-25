# The Session Record and the session view: which decisions follow T3 Code, Orca, both or neither

Area: ADR 0004, ADR 0013, ticket "Who owns the session record" (issue 6, points 1 to 12), ticket "What the session view looks like" (issue 10, points 1 to 8). Paths are relative to `references/t3code` or `references/orca`. Nothing was run: everything about the apps was read in their code or design notes.

## 1. Count

(to be filled)

## 2. The departures

(to be filled)

## 3. Follows both apps

(to be filled)

## 4. No decision to compare

(to be filled)

## 5. Corrections

(to be filled)

## 6. Not read, not found, unsure

(to be filled)

## Progress

One line per decision. A point or ADR sentence with several separable decisions has one line per decision. ADR sentences that record the same decision as a point share its line.

- [open] ADR 0004 + 6.1a: DM Bench keeps its own Session Record; everything shown comes from it
- [open] 6.1b: a Harness Conversation is only working memory the Session points to
- [open] ADR 0004 + 6.2a: DM Bench assumes it is the only writer and does not check itself
- [open] 6.2b: a Harness Adapter passes on a refusal when the harness reports a second writer
- [open] ADR 0004 + 6.3: deleting a Session deletes the record and leaves the harness's files
- [open] ADR 0004 + 6.4a: the record is one line, no tree of branches
- [open] ADR 0004 + 6.4b: nothing is removed; a rewind marks later items as rewound
- [open] ADR 0004 + 6.4c: a fork is a new Session with its own copy up to the fork point
- [open] 6.5a: messages, thinking, diffs and images are stored whole
- [open] 6.5b: a single tool output has a high safety limit, keeps start and end, records original size
- [open] 6.5c: each Turn records its Harness, Model, options and usage
- [open] 6.5d: raw harness messages kept only for unknown rows
- [open] 6.5e: encrypted thinking stays in the Harness Conversation
- [open] 6.6a: every message records who sent it
- [open] 6.6b: every message records through what it was sent
- [open] 6.6c: a Session records its parent Session and whether fork or started by it
- [open] ADR 0013 + 6.7a: switching to a Harness with nothing to resume starts fresh with a text Handoff from the record, never a translated file
- [open] ADR 0013 + 6.7b: the Handoff is stored in the record as sent
- [open] ADR 0013 + 6.7c: a Session keeps every Harness Conversation and switching back resumes it
- [open] ADR 0013 + 6.7d: on switching back only the missed part is sent
- [open] 6.7e: a Model switch inside one harness stays in the same Harness Conversation
- [open] ADR 0013 + 6.7f: Handoffs come with the second harness; size and direct history decided later
- [open] 6.8a: the record lives on the Host alone; a Remote keeps a copy it can throw away
- [open] 6.8b: drafts and unsent messages live on the Remote, not in the record until the Host accepts
- [open] 6.8c: every change gets a running number; a returning Remote asks for everything after it
- [open] 6.8d: a Remote too far behind loads a fresh copy
- [open] 6.9a: a Session reads another Session through its record, never through harness files
- [open] 6.9b: a message from a Session names it as sender; reaching designed later
- [open] 6.10: an imported session becomes a normal Session and DM Bench continues that Harness Conversation
- [open] ADR 0004 + 6.11a: catching up reads history back when the Harness Conversation holds more
- [open] ADR 0004 + 6.11b: adds missing and completes unfinished items, matched by the harness's own id kept on every item
- [open] ADR 0004 + 6.11c: catching up never removes an item or changes a finished one
- [open] 6.11d: marks where a Session was continued outside DM Bench
- [open] ADR 0004 + ADR 0013 + 6.12a: a gone Harness Conversation leaves the Session readable and it continues through a Handoff
- [open] 6.12b: DM Bench says so when it happens
- [open] 10.1a: one centred column, user bubble on the right, answer as plain text
- [open] 10.1b: a finished Turn folds its work behind one line with the duration and shows the answer
- [open] 10.1c: opening the fold shows thinking and tool calls as rows
- [open] 10.2: a Harness Request takes the place of the message box, with the Harness's answers
- [open] 10.3: not decided: Stop while a Harness Request is open
- [open] 10.4: rewound items stay in place, dimmed and labelled
- [open] 10.5a: card under the answer lists changed files
- [open] 10.5b: it opens their diffs in a panel on the right
- [open] 10.5c: sidebar with Projects and their Sessions underneath
- [open] 10.5d: sidebar mark for working, waiting for the user, finished and unread
- [open] 10.5e: todo list docked above the message box
- [open] 10.5f: message box carries the Harness Options Model, thinking level, permission mode
- [open] 10.5g: a "Latest" button when scrolled away from the end
- [open] 10.6: variants B and C seen and not chosen
- [open] 10.7: Daniel tried the prototype on the Pixel 6; smoothness check left to issue 14
- [open] 10.8: the prototype gets no fixes; blank moments to be fixed in the real interfaces
