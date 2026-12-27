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

A part Variant A does not draw is built from `@dm-bench/ui`'s parts in its tokens, and Daniel sees it before its ticket is done. The parts he approved, each with its date:

- 28 December 2026: the soft message of `ErrorBoundary`, for a fault in the sidebar, the main area or the diff panel: centred, an alert icon, a title, a note on what still works, and "Retry", with "Close" beside it in the diff panel. Variant A draws no fault state. From ["Show changes" opens the diff panel, and a fault is caught where it shows](https://github.com/DanielMulec/DM_Bench/issues/70).

## The screenshot check

Before reporting done on a change to what the Window draws:

1. Run `pnpm shots`. It plays recordings through real Hosts into the Window's page and saves each state it knows in Light and in Dark, at 1440 × 900 apart from a short and a narrow Window, into `.shots/`.
2. Open every shot the change touches, in both schemes, next to the `a-wide-*.png` that draws the same state, or for a state Variant A does not draw, next to the one that draws its parts (the sidebar, the message box, a card, a Turn). Fix each difference.
3. A state the change adds to the Window gets its own shot in `programs/window/shots/shots.browser.test.ts`.

Your report names the shots you compared.
