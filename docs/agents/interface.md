# The Window's look: Variant A, and the screenshot check

For the agent that plans or builds anything the Window draws: a spec, a ticket, a component, a style. Spec 3 built its sidebar, marks, rename, dialog and switch from raw HTML because nothing it read named the design, and its QA found 22 visual defects.

## The design

Variant A, "answer first", of the session view prototype is the design. Daniel chose it on 25 December 2026, in [What the session view looks like](https://github.com/DanielMulec/DM_Bench/issues/10).

- **Code**: the branch `origin/prototype/session-view`, folder `prototypes/session-view/`, never merged. Read it with `git show origin/prototype/session-view:prototypes/session-view/<path>`. Start with `src/index.css` (the Light and Dark tokens and the text styles), `src/components/ui/` and `src/leaf/`; `NOTES.md` there names the libraries it is built with.
- **Screenshots**: `a-wide-*.png` in the main checkout's `references/snapshots/2026-12-24/session-view-prototype/`. They are local only, so a worktree reaches them through the main checkout's path.

The Window's visual design follows Variant A with no deviation. Where building it as Variant A draws it meets a genuine technical conflict, tell Daniel before diverging, and add the deviation he approves to this list with its date:

- 25 December 2026: Stop sits on a Harness Request's card, point 3 of the resolution of [What the session view looks like](https://github.com/DanielMulec/DM_Bench/issues/10).
- 25 December 2026: rewound Turns are hidden, not dimmed, as [Which decisions on driving a Harness and on the Session Record that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/28) changed it.
- 27 December 2026: a Folder+ icon, not `+`, adds a Project in the sidebar.
- 28 December 2026: the diff panel colours its lines with `@dm-bench/ui`'s one syntax highlighting palette, the same as code in an answer and on a permission card.
- 28 December 2026: the pick of Turns cuts a Turn's message after its last whole word within 48 characters and ends it with "…", where Variant A cuts it at the 48th character; only a word longer than that is cut there. From [Spec 4: Seeing the work](https://github.com/DanielMulec/DM_Bench/issues/63).
- 28 December 2026: line counts leave out a side with no lines, so a deleted file's read "−N" and a new one's "+N", on the card of a Turn's changes, in the diff panel and in a permission's preview; "+0" shows only when neither side has any. From [Spec 4: Seeing the work](https://github.com/DanielMulec/DM_Bench/issues/63).

A part Variant A does not draw is built from `@dm-bench/ui`'s parts in its tokens, and Daniel sees it before its ticket is done. The parts he approved, each with its date:

- 28 December 2026: the soft message of `ErrorBoundary`, for a fault in the sidebar, the main area or the diff panel: centred, an alert icon, a title, a note on what still works, and "Retry", with "Close" beside it in the diff panel. Variant A draws no fault state. From ["Show changes" opens the diff panel, and a fault is caught where it shows](https://github.com/DanielMulec/DM_Bench/issues/70).
- 28 December 2026: the list of background tasks, docked above the message box and above the todo list's line. Folded, a spinner and the one task's title, or "N background tasks running". Opened, "Stop all" in its head and a row per task: its kind's icon, its title, its kind, how long it has run, and "Stop", which reads "Stopping…" until the Harness reports the task's end. A watch has the Eye icon and reads "Watch", a workflow run the Workflow icon and "Workflow run", in the list and on its card in the conversation. A fault inside an opened task's card shows the soft message of `ErrorBoundary` there, with "Retry". Variant A draws the line as "N subagents are still working", no list, and a card for a subagent alone. From [The list of background tasks, with Stop for one and for all](https://github.com/DanielMulec/DM_Bench/issues/75) and [Subagents, workflow runs and watches in the background, and their requests](https://github.com/DanielMulec/DM_Bench/issues/77).
- 28 December 2026: the menu of Slash Commands above the message box, built from `@dm-bench/ui`'s `Listbox`. Open, a row per command: `/name` and its argument hint in the monospace font, then its description, with the active row highlighted. Narrowed, the commands that match what was typed. With no match, one line in the menu's place that says so. A held-back command's notice stands above the message box in the look of Variant A's quiet notice: small, muted, with an alert icon. With such a notice or a failed request's alert above the message box, the menu stands above them instead of covering them: shot 96 draws it above the notice, and a journey checks it above the alert ([Spec 4: Seeing the work](https://github.com/DanielMulec/DM_Bench/issues/63)). Variant A draws no menu and no held-back command; a sent Slash Command's monospace bubble is its own. From [The menu of Slash Commands](https://github.com/DanielMulec/DM_Bench/issues/68) and [`/rename`, the held-back commands, and a compaction](https://github.com/DanielMulec/DM_Bench/issues/72).
- 28 December 2026: the open list of the pick of Turns in the diff panel's head, from `@dm-bench/ui`'s `Select`, built on Base UI: a popup below the pick and as wide as it, a row per Turn, a check mark on the picked one. Variant A draws the system's own list. Closed, the pick keeps Variant A's look, dimmed and cut to the width, and the "Changes" control in the Session's head is Variant A's, pressed while the panel is open. From [The "Changes" control in the Session's head, the pick of Turns, and the narrow Window](https://github.com/DanielMulec/DM_Bench/issues/76).
- 28 December 2026: the states of an image that Variant A does not draw. A thumbnail in the message box is dimmed under a spinner while it is on its way to the Host, and has a border and an alert icon in the destructive colour when it failed, with the reason in a line under the row; one that reached the Host is Variant A's. An image in the conversation is a muted square while it loads, and one with an alert icon when it cannot be shown, the reason on hover. A file that is not attached says why above the message box, or above the request card in its place, in the small muted line Variant A draws there. From [Attach an image and send it](https://github.com/DanielMulec/DM_Bench/issues/69) and [Paste and drop, images into a running Turn, and removing stored files](https://github.com/DanielMulec/DM_Bench/issues/73).

## The screenshot check

Before reporting done on a change to what the Window draws:

1. Run `pnpm shots`. It plays recordings through real Hosts into the Window's page and saves each state it knows in Light and in Dark, at 1440 × 900 apart from a short and a narrow Window, into `.shots/`.
2. Open every shot the change touches, in both schemes, next to the `a-wide-*.png` that draws the same state, or for a state Variant A does not draw, next to the one that draws its parts (the sidebar, the message box, a card, a Turn). Fix each difference.
3. A state the change adds to the Window gets its own shot in `programs/window/shots/shots.browser.test.ts`.

Your report names the shots you compared.
