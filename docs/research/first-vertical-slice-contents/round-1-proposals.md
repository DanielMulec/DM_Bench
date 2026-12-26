# 25 proposals for the vertical slices of Milestone 1, not decided

**Status.** These 25 questions were put to Daniel on 26 December 2026 and he answered none of them: the same day the plan changed, and each proposal now waits for the vertical slice that builds it. In this file "vertical slice 1" still means what is now Milestone 1. Which vertical slice each question belongs to is in the resolution of the ticket "What the first vertical slice contains and how it is cut into thin steps". The paths named below as `round-1-draft.md`, the three reviews and the scouts' reports are local files under `references/snapshots/2026-12-26/` in the main checkout and are not on this branch. The two reports of what was run are beside this file: `sdk-message-echo.md` and `pinned-node.md`.

Ticket: "What the first vertical slice contains and how it is cut into thin steps". 25 questions on what vertical slice 1 builds and on values the spec sets, left to this ticket by the tickets closed since 25 December 2026. Round 2, after his answers, is the thin steps.

Everything about the apps is read in `references/t3code` (`fa1b6d7f`) and `references/orca` (`bcf5e20a`), not run. Two things were run on Daniel's Mac today and are marked "observed": `../sdk-message-echo/report.md` and `../pinned-node/report.md`.

Where the lines are: `round-1-draft.md` in this folder holds each question with its paths and lines as drafted. Three `reviewer` agents on the other vendor's model checked the draft against the code (`review-q01-q09.md`, `review-q10-q18.md`, `review-q19-q25.md`); each review gives, per question, the corrected two lines "T3 Code" and "Orca" with their paths and lines. This file is the draft with their findings worked in, and for every sentence below the path and line is in the review of that question, or in the draft where the review confirmed it. The session opened the lines of Q2 (Orca) and Q23 (Orca); every other line was opened by a scout and then by a reviewer, not by the session.

Changed after the review:

- Q1: "both apps have all of it" was wrong; some of the decisions are DM Bench's own. The reason given is narrowed.
- Q2: both apps read Claude Code's status notes. Orca treats a terminal note as a refusal only before "started". The proposal takes that rule.
- Q3: the exception for `/new` and `/reset` changes point 2 of the ticket on rebuilt features, and says so.
- Q5: the two apps deliver a finished command's output differently; the "in common" line is corrected.
- Q6: there is no shared 16 KiB rule. The proposal names Orca's form as Orca's, and takes T3 Code's flush after 800 ms.
- Q7: neither app sends a Turn's own data for every Turn a part touches. The proposal is named as one step beyond both.
- Q8: a deleted Session draws no notice in either app. "Offline" shows at once in both; only "reconnecting" waits 2 s. Orca's manual button shows only after automatic loading stops.
- Q9: "only Send is held in both" was wrong. The proposal is reduced to what the apps share, and Orca's guard is left out.
- Q10: "drop" was too strong for both apps, and T3 Code's "half" is no guarantee.
- Q11: T3 Code builds its list of Turns from loaded messages; only Orca reads an outline from its host.
- Q12: T3 Code's Stop passes only a message waiting to go into the running Turn. Orca's six is a ceiling for restarts.
- Q14: two kinds of doubt were mixed: the Window not hearing from the Host, and the Host not hearing from Claude Code.
- Q17: T3 Code's 80 MiB for all images of a message was missing.
- Q18: Orca's small journal is what makes IndexedDB safe when the Window closes; the proposal now takes it.
- Q19: "nothing installed by hand" was too strong, and pnpm's download is neither app's mechanism.
- Q20: both apps wrap their list library in much scroll code of their own, so a later switch is no small change. The proposal for the list changed from T3 Code's library to Orca's.
- Q21: T3 Code keeps the real home folder and a temporary data folder; Orca's test profile is seeded.
- Q22: Orca has a directly comparable test, and both apps have automated tests of the list following a growing answer. The check by hand became automated tests.
- Q23: Orca's chat draws a Turn's changes inline; the opener is for opening a file. The proposal changes the two Modules and two Slots decided for vertical slice 1.
- Q24: Orca's in-app switch installs a build that already exists and is signed. That Claude Code inside DM Bench can run the build script is proven by neither app and has to be run.
- Q25: the definition follows Orca's form of replay, as ADR 0020 decided.

## Part A. What vertical slice 1 builds of the four tickets closed since

### Q1. Vertical slice 1 builds the decisions of the four tickets in full

The four: how a Client opens a long Session, how the Host accepts a Client Request and survives a crash, what a Session Item records, and where the Host keeps its data.

- T3 Code: opens a chat with a bounded newest part, saves a change together with its receipt and the work it still owes, and puts unsent messages back into a held queue after a restart.
- Orca: opens a chat with a bounded newest part, saves receipts and the state of each message, and works out after a restart what it owes and which messages are held.
- In common: a bounded newest part, a save before acting, and a queue that survives a restart. Some of DM Bench's decisions are its own and in neither app: the check on a Session Position, and a folder per Module.
- Proposal: vertical slice 1 builds all of it, the queue with its list included. The first read, write and recovery paths are costly to change once code relies on them (the session's inference). From the first Session on that means: for a Session Item a Harness reports, the id its Harness Adapter computes with the Harness's raw id beside it; for every Session Item, how it closed and its Turn or that it has none; for a subagent's item, which subagent made it and that subagent's parent; and for each Turn, the Harness Conversation it ran on and, where a background task's end opened it, the Turn that work came from. Left out, as those tickets already decided: a Catch-Up, a revision count on a Session Item, a Module's own folder, pointing a Project at a new folder, and Pairing for a Remote.

## Part B. Claude Code

### Q2. What counts as "Claude Code confirmed the message"

- Observed today (Agent SDK 0.3.358, Claude Code 2.1.358): Claude Code sends a copy of a message back (the "echo") only when started with the option `replay-user-messages`. A message handed in under an id of our own comes back under that id. A message handed in while a Turn ran got a note "queued" at once and its echo 17 s later, when Claude Code took it up. When the process was closed one second after hand-in, the stream showed "queued" and ended, and Claude Code did not know the message afterwards. No refusal was seen. The status notes are not in the SDK's type definitions.
- T3 Code: for a message sent into a running Turn it takes the note "started", or an answer tied to the message's id, as proof. On a note "cancelled", "discarded" or "refused" it leaves the message waiting and sends it as the next turn.
- Orca: starts Claude Code with `replay-user-messages`. A message counts as written first and is settled later, by the echo or by a result tied to its id. A note "cancelled", "discarded" or "refused" means refused only while the message had not started; after "started" the delivery stays in doubt.
- In common: both tie the proof to the single message, and neither takes "queued" alone as proof.
- Proposal: mostly Orca. The Claude Code Harness Adapter starts Claude Code with `replay-user-messages` and hands each message in under an id of DM Bench's own. "Confirmed" is the echo under that id. "Refused" is a message that could not be written to Claude Code at all, or one for which a note "cancelled", "discarded" or "refused" arrives before any "started". Everything else is "nothing", which the Host treats as possibly handed over. The notes "refused" and "discarded" were not produced in today's runs.

### Q3. A typed `/clear`, `/new` or `/reset`

Decided: vertical slice 1 holds all three back with a notice; later `/clear` lets the Session go on with a fresh Harness Conversation.

- T3 Code: takes a bare `/clear` for itself: nothing is sent, and the next message starts a fresh Claude conversation in the same chat. `/new` and `/reset` go to Claude Code as text. It does not ask whether the user has a command of their own called `clear`.
- Orca: takes `/clear` for itself too. `/new` and `/reset` are refused with "This command isn't available in Claude chats, so it was not sent.", unless Claude Code's list of commands names a command or skill of the user's own under that name; then the message is sent.
- In common: `/clear` belongs to the app, whether or not the user has a command of that name.
- Proposal: `/clear` stays DM Bench's own, as in both. `/new` and `/reset` are held back with the notice, unless Claude Code's list names a command or skill of the user's own under that name; then they are sent, as Orca does. This changes the decision that all three are always held back.

### Q4. Suggested next messages come after vertical slice 1

- T3 Code: shows the suggestion as grey text in the empty message box with a "Tab" hint; Tab, Right Arrow or a click on the hint put it into the box and send nothing. On at first. Its settings text: "Each is an extra cached request on your plan."
- Orca: the same display and keys, on at first.
- In common: both show suggestions, on at first, held in memory and never saved in the conversation.
- Proposal: DM Bench shows them as both do, with a setting that is on at first, and builds this after vertical slice 1. Adding it later touches no saved data: it is an option when Claude Code starts, one value in the Host's memory, and its delivery to the Client.

### Q5. The live output of a running shell command

- T3 Code: shows it. The output travels beside the numbered changes, on a subscription of its own that is open only while that command's row is expanded. For Claude Code it reads the file Claude Code writes for a running command. When the command has ended, the row carries no output and the view fetches it when the row is opened.
- Orca: shows no live output for Claude Code. The row says the command runs, and the result arrives once, when the command has ended, as a preview of its first 16 KiB with "Show full output".
- In common: a row while the command runs, and the saved result after it ends.
- Proposal: vertical slice 1 does what Orca does for Claude Code: a running command shows as running, and its result shows when it ends. Live output comes later, as a subscription of its own beside the numbered changes, which is T3 Code's way and adds to the connection without changing saved data. Given up until then: a long command, such as a test run, shows nothing until it ends.

## Part C. A long Session

### Q6. The numbers for pages, shortening and saving

Decided: the newest part aims at 1 MiB, about 10 Turns and about 500 Session Items.

- T3 Code: an older page aims at 2 MiB. What a row carries depends on its kind: a command's output is left out and fetched when the row is opened, other tool data comes in a compact form. A Client that is behind is sent what changed up to 128 changes and 1 MiB. Streamed text is saved at Markdown boundaries, at most every 400 ms, whole after 800 ms without new text, and at the end.
- Orca: an older page aims at about 2 MiB. A tool result or a diff comes as its first 16 KiB with a mark, and "Show full output" fetches the rest. Message text is whole unless one item is larger than a page; then it is shortened visibly. A Client that is behind is sent what changed up to 200 changes, within a size limit. Its list of changes holds about a day and at most 4,096 entries per chat. For Claude Code, streamed text is sent on quickly and saved more rarely.
- In common: about 2 MiB for an older page, less detail sent than saved, the full content fetched on demand, and a bounded amount for a Client that is behind.
- Proposal, all starting values that can change without a rewrite:
  - an older page aims at 2 MiB, as both;
  - a tool result or diff over 16 KiB comes as its first 16 KiB with a control that fetches the rest, and other content is shortened only when one Session Item is larger than a page, as Orca;
  - streamed text is saved at Markdown boundaries, at most every 400 ms, whole after 800 ms without new text and at the end, as T3 Code, because ADR 0022 took T3 Code's way;
  - a Client is sent what changed while it is at most 200 changes behind and within Orca's size limit, and the List of Changes holds about a day and at most 4,096 entries per Session, as Orca, because ADR 0020 took Orca's form.

### Q7. A Turn that the newest part cuts in two

- T3 Code: the cut can fall inside a Turn. The cut Turn's line reads "Worked for 2m 3s", counted from the first loaded row, except for the newest Turn, where it uses the real start and end. For the newest Turn it can add the user's message that started it.
- Orca: the cut can fall inside a Turn. When the Turn's own record, with start and end, is among the loaded rows, the line shows the true duration. When it is not, that Turn's rows draw unfolded with no line, except for a Turn that is still running.
- In common: the cut may fall inside a Turn, and the line shows a duration where the app can work one out. Neither sends a Turn's own data for every Turn the part touches.
- Proposal: the newest part may begin inside a Turn, as in both. One step beyond both: a part carries the Turn's own data (start, end, how it closed) for every Turn it holds a Session Item of, so the fold line always shows the true duration. The card of changed files comes from the Turn's two snapshots, as in T3 Code, and so does not depend on what is loaded.

### Q8. What the session view shows while it loads, loses the Host, or loses its Session

- T3 Code: earlier parts load on scrolling near the top, and a button "Load earlier turns" is there too. It says "Syncing messages..." while a chat gets what it missed. A lost host shows "reconnecting" after 2 s and "offline" at once, with a button to retry. A chat deleted elsewhere: the view goes to its home screen, with no notice.
- Orca: earlier parts load on scrolling near the top; a button shows only when automatic loading has stopped or failed. No "syncing" state. A lost host shows "reconnecting…" after 2 s and "offline" at once. A chat deleted elsewhere: its tab is removed, with no notice.
- In common: automatic loading with a manual way, "reconnecting" after a short grace and "offline" at once, and leaving a deleted chat without a notice.
- Proposal: what both share, with T3 Code's button that is always there and T3 Code's "Syncing…" while a view gets what it missed. A Session deleted while it was open: the view leaves it and shows the start view, with no notice.

### Q9. Acting while the Host is unreachable

- T3 Code: Send is disabled with "Environment disconnected". Stop and the approval buttons in the conversation stay pressable; pressed without a host they fail with "<host> is not connected." The host refuses an answer to a request that is no longer open.
- Orca: Send is held while its host is reconnecting or offline, and typing goes on. Stop stays pressable. The host refuses an answer to a request that is no longer open: "This question was already answered or has changed." It also makes a request's buttons inert while the view does not know which requests are current.
- In common: Send is held, and the host is the judge of an answer to a request that is no longer open.
- Proposal: what both share. Send is held with the reason, and typing goes on. Stop and the buttons of a Harness Request stay pressable and fail at once with the reason when the Host is unreachable. The Host refuses an answer to a Harness Request that is no longer open, with Orca's sentence; an identical second answer counts as success, as decided. Orca's extra guard is left out: DM Bench's view gets the open Harness Requests together with the newest part.

### Q10. Three cases for the spec

- A change to a Session Item older than what the Client holds. Both apps do not insert the older item because it changed; a page read later brings it as it is then. Both still apply what the change says about things outside the loaded items, such as the running Turn. Proposal: the same.
- The things that always come with the newest part are larger than its target. T3 Code keeps them inside the part, lets the part grow past its target and always includes the newest row. Orca reads waiting requests apart from the page, in pieces. Proposal: T3 Code's, because DM Bench sends these things inside the newest part.
- A Client that falls behind while it is connected. T3 Code ends the subscription of a Client whose waiting changes pass 1,000 items or 8 MiB. Orca merges waiting updates and ends a stream it cannot serve. Both Clients then ask again from the position they hold. Proposal: the Host ends that subscription at T3 Code's two numbers, and the Client subscribes again from its Session Position.
- Not in this round: a rewind that arrives while an older page is on its way. Vertical slice 1 builds no rewind, so the case goes to the vertical slice that does.

### Q11. No cap on a Client's memory, no search inside a Session and no list of Turns in vertical slice 1

- T3 Code: no cap found on what its Client keeps of an open chat. It searches a chat on its host and builds a list of the user's messages for jumping from what is loaded.
- Orca: keeps about 1,024 of the main agent's items and pages the rest back in. It searches on its host and reads an outline of the user's messages from its host.
- In common: both have search on the host and a way to jump between the user's messages.
- Proposal: vertical slice 1 has no cap, as T3 Code, and builds neither search nor jumping, which both apps have. All three come later and change no saved data: search and an outline are requests of their own. Given up until then: finding something in a long Session means scrolling.

## Part D. Client Requests and the queue

### Q12. In which order the Host carries out the work it owes, and what is tried again

- T3 Code: within a chat, one piece of work at a time, oldest first. Two exceptions: a Stop does not wait behind a message that waits to go into the running Turn, and making a title runs beside the rest. A piece that fails is tried up to five times by default, with waits that double from 100 ms.
- Orca: no general saved list. One loop per chat hands over the oldest accepted message first, one at a time. A hand-over that may have happened is not tried again. Making the automatic title is tried again after 2 s and 4 s. After a restart at most six chats' agents are started again at once, chats cut in the middle of a Turn first.
- In common: within a chat, messages go one at a time and oldest first, and making a title is tried again a few times.
- Proposal: within a Session the Host carries out its owed work one piece at a time, oldest first, with T3 Code's two exceptions. Work that is safe to repeat is tried up to five times with growing waits, as T3 Code. DM Bench never by itself hands a message or an answer to a Harness a second time while the first time may have happened, as decided. After a restart at most six Sessions' Harnesses start at once, those cut in the middle of a Turn first, as Orca.

### Q13. The id of a second attempt, and how long the sending Client waits

Decided: a message that was never handed over and is sent later becomes a new Session Item.

- T3 Code: uses the first message item again, under its id. Its Client gives each attempt 60 s.
- Orca: its host makes a new id when it takes the queued message up, and the queue entry keeps the old one. Its Client's deadline is 30 s.
- Proposal: the Host makes the new id, as Orca. The sending Client waits 30 s for the Host's answer, as Orca. After a lost connection it sends the same Client Request again under the same id, as decided.

### Q14. Three texts

Neither app draws a mark on a sent message that is in doubt, so the first two texts are DM Bench's own.

- The Window has not heard from the Host within the wait. Proposal: the message carries "Not confirmed" and, when opened, "DM Bench has not confirmed this message yet."
- The Host handed the message to Claude Code and got no confirmation. Proposal: the message carries "Not confirmed" and, when opened, "DM Bench could not confirm that Claude Code received this message. It is not sent again by itself.", with a control that copies the text into the message box. A Stop stops the Turn as usual and leaves the mark.
- A Harness did not confirm an answer to a Harness Request. T3 Code: "Answer delivery not confirmed", with "T3 Code could not confirm that your answer reached the agent. If the run stays stuck, stop it and try again." Orca: "Your answer was recorded but the agent did not confirm it." Proposal: Orca's sentence with the Harness's name: "Your answer was recorded but Claude Code did not confirm it."

### Q15. The queue in the session view

- T3 Code: the queue sits at the end of the conversation, above the message box. A held queue has no words of its own; the message box's main button becomes "Resume thread" while the box is empty. A queued message offers Send now, Edit, Remove and Move up or down, where they apply.
- Orca: the queue is a block directly above the message box. A held queue's header says "Paused", with "Resume" and "Clear all"; the two disable each other while one is under way. A queued message offers a send-now button, Edit, Delete and reordering by dragging or by keys, where they apply.
- In common: above the message box; send now, edit, remove and reorder on a message that permits them.
- Proposal: what both share, with Orca's header for a held queue: "Paused", "Resume" and "Clear all".

## Part E. Storage

### Q16. The Data Folder's name

- T3 Code: `~/.t3` as its base, with a Git worktree's development data inside that worktree.
- Orca: Electron's own folder, `~/Library/Application Support/orca`, with development profiles beside it.
- Proposal: T3 Code's arrangement, as decided: `~/.dmbench` for the Installed Copy and `<checkout>/.dmbench`, gitignored and empty at first, for a Development Copy.

### Q17. Database threads, and limits for attached files

- T3 Code: four reader threads and a separate worker that moves the write-ahead log into the database file. An image up to 10 MiB, all images of one message up to 80 MiB, at most 100 attachments; GIF, JPEG, PNG and WebP count as images. An upload that was never sent can be removed after 24 hours, a half-finished one after one hour.
- Orca: four readers and a separate worker for the log. An upload up to 50 MiB; at most 64 parts per message; the same four image types, with HEIC and TIFF converted to JPEG first. An upload that was never sent can be removed after seven days, a half-finished one after one hour.
- In common: four readers, a separate worker for the log, the four image types, and one hour for a half-finished upload.
- Proposal: what both share, and where they differ T3 Code's numbers: 10 MiB for an image, 80 MiB for all images of a message, at most 100 attachments, and 24 hours for an upload that was never sent. Vertical slice 1 takes images only, as decided.

### Q18. Where the Window keeps unsent text

- T3 Code: `localStorage`, one entry for all drafts, filed by host and chat, with pasted images inside it as text.
- Orca: IndexedDB, one record per chat, holding the text and references to images that are files on its host. Beside it a small `localStorage` journal that catches changes not yet written when the window closes, so that nothing typed is lost and nothing sent comes back.
- In common: unsent text is kept in the window's browser storage, apart from the conversation.
- Proposal: Orca's: IndexedDB with one record per Session, holding the text and references to images, with Orca's small journal. It is filed under the Host, as ADR 0018 decided and T3 Code does. DM Bench decided that every image is a file on the Host, so images inside `localStorage`, as in T3 Code, do not fit.

## Part F. The stack and the tests

### Q19. Which Node the checks and the tests run on, and how it gets onto the Mac

Decided: Node and pnpm are named in `package.json`; no machine-wide tool manager. The stack pins Node 24.24.0, the one Electron ships.

- T3 Code: names an exact Node and pnpm in `package.json`. Its developers install Vite+ machine-wide, which fetches that Node. CI reads the same line.
- Orca: names Node 24 and an exact pnpm in `package.json` and tells a developer to install Node 24 by hand. CI reads the same line unless a job names a version, and a daily job runs the unit tests on Node 24 and 26.
- Observed today on Daniel's Mac: with Node 24.24.0 named in `package.json` as a runtime to download, pnpm 12.29.0 fetched it (53 MB, once) and ran scripts, tools, install steps and a Git hook that calls `pnpm exec` on it, in a workspace too. A bare `node` stayed Homebrew's 26.11.1. A hook finds pnpm only when Homebrew's folder is on its search path.
- In common: Node and pnpm are named in `package.json`, and CI reads Node from there.
- Proposal: the checks and the tests run on Node 24.24.0. `package.json` names it and pnpm fetches it at install; this is neither app's mechanism, taken because it keeps T3 Code's exact pin without a machine-wide tool. By hand a developer installs pnpm, which Daniel's Mac has. Every script and hook starts through pnpm. Not run yet, and due in the first build step: CI reading that line, and a machine that has only pnpm.

### Q20. What draws the conversation: Markdown, code, diffs and the long list

- T3 Code: Markdown through its own fork of `@pierre/words`, installed from a file inside its repo, with a cleaner for HTML. Code and diffs through `@pierre/diffs` with the `@pierre/highlights` lexers. The long list is `@legendapp/list` with a patch of T3 Code's own and much scroll code around it. Its code notes: "A fresh LegendList hides its rows until it measures them."
- Orca: Markdown through `react-markdown` with `remark-gfm`, `remend` for Markdown that has only half arrived, and a cleaner for HTML. Code through `@pierre/highlights`, diffs through `@pierre/diffs`. The long list is `@tanstack/react-virtual`, unpatched, with much scroll code around it.
- In common: `@pierre/highlights` for code and `@pierre/diffs` for diffs; HTML in an answer is cleaned; finished blocks of an answer are not drawn again when more text arrives; the list library does not bring following the end by itself.
- Proposal: `@pierre/highlights` and `@pierre/diffs`, as both. Markdown as Orca, because T3 Code's renderer is its own fork. The long list as Orca, `@tanstack/react-virtual`, because Orca uses it unpatched where T3 Code patched its library. Following the end and keeping the place are DM Bench's own code either way, and Q22 tests them. A later change of the list library would be a rewrite of that code, so this choice is meant to hold.

### Q21. The test that starts the built app

Decided: one test starts the built app and opens a prepared Session, with no Harness in it, as T3 Code's launch check does.

- T3 Code: starts the app on a copy of a database saved by an older build, in a temporary data folder, so the app has to migrate it. It passes when the sidebar lists the prepared chat and its message shows. It runs in CI on Linux when files on the start path changed, and on the packaged macOS and Linux apps before a release.
- Orca: its tests start the built, not packaged, app on a fresh seeded profile with a prepared Git repository, in CI on Linux.
- In common: the built app, data of its own for the test, CI on Linux, and more checked than that a process started.
- Proposal: as T3 Code. The prepared data is a database file kept in the repo, saved by an earlier build, holding one Project and one Session with one message; the test passes when the sidebar lists that Session and the message shows. It runs in CI on Linux. DM Bench's own addition: the script that builds the Installed Copy runs it on the packaged app before the new copy is put in place.

### Q22. Automated checks of a long Session

- T3 Code: a test runs prepared long chats through the real server routes and fails when opening, an older page or a replay sends more than a budget. Browser tests check that the list follows a growing answer through a resize.
- Orca: tests with 300, 3,000 and 30,000 prepared rows fail when opening or returning forms too much data or does too much database work, and check that the reader arrives at the newest state. Tests check keeping and releasing the follow of a growing answer.
- In common: automated size limits on prepared chat data that also check the result, and automated tests of the list following a growing answer.
- Proposal: both, in vertical slice 1. One test on the Host: a prepared Session with many Turns and one long answer in bursts, through the real connection, failing when opening, an older page or a Replay sends more than its target of Q6, and checking that what arrives is right. And tests of the list in a real browser page: it follows a growing answer, lets go when the user scrolls up, and keeps its place when earlier parts load.

## Part G. Modules, the copies, and a word

### Q23. An action that crosses Modules

The vision asks for Modules that never use each other and can be switched off. Neither app has that boundary, so the design is free here.

- T3 Code: its chat opens its built-in diff panel on the right through shared state, and leaves the control out where no diff is available.
- Orca: its chat draws a Turn's changes inside the conversation. Opening a changed file goes through an opener the chat is handed from outside, and without one the control is not shown. Elsewhere, its connector router answers "unsupported" when no handler is registered.
- In common: the chat draws or opens diffs without a separately registered part, and both leave a control out when it cannot act.
- Proposal: the Core has named actions. A Module registers with the Core that it carries out an action; another Module asks the Core for it; the Core passes it on or answers "unavailable", and the asking Module then leaves the control out. In vertical slice 1 the diff panel on the right is a Module of its own that registers "show the changes of a Turn", so the rule is proven with the handler present and absent. This changes what was decided for vertical slice 1 from two Modules and two Slots to three of each, and is recorded as an ADR.

### Q24. The Installed Copy and the Development Copies in vertical slice 1

- T3 Code and Orca: both give a Git worktree its own development data and ports, and both build a Mac app from a checkout with one command. Orca can switch, from inside the running app, to a local build that already exists and carries the same signature.
- Proposal: vertical slice 1 builds everything decided on 25 December 2026 except the "Update" button: the Development Copy with its own name, icon, Data Folder and ports per checkout, hidden when an agent starts it, with its debugging port written to a file; the login shell's `PATH` with known tool folders as a fallback; and the script that builds the Installed Copy from `main` with its version stamp, runs the launch test, places the new copy beside the running one and swaps at quit. The button comes after vertical slice 1 and calls the same script. Until then Daniel asks Claude Code inside DM Bench to run the script, and quits and reopens DM Bench. Neither app proves that this works from a copy started by double-click, so the step that builds the script runs it that way once; if it fails, the fix belongs to vertical slice 1.

### Q25. A word for what a Client gets after it was away

- T3 Code: "replay": its host reads the saved events after the Client's position and sends them, or a fresh snapshot when it cannot.
- Orca: "replay": its host takes the changes the Client missed and sends the affected items as they are now, or a fresh newest page when it cannot.
- In common: both say "replay" for serving what a returning reader missed, apart from replacing its view with a fresh one.
- Proposal: **Replay**: what the Host sends a Client that returns with a Session Position, namely the things that changed in that Session since, as they are now. When the Host cannot do that, it answers with a fresh newest part, which is not called a Replay.
