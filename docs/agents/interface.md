# The Window's look: Variant A, and the screenshot check

For the agent that plans or builds anything the Window draws: a spec, a ticket, a component, a style. Spec 3 built its sidebar, marks, rename, dialog and switch from raw HTML because nothing it read named the design, and its QA found 22 visual defects.

## The design

Variant A, "answer first", of the session view prototype is the design. Daniel chose it on 25 December 2026, in [What the session view looks like](https://github.com/DanielMulec/DM_Bench/issues/10).

- **Code**: the branch `origin/prototype/session-view`, folder `prototypes/session-view/`, never merged. Read it with `git show origin/prototype/session-view:prototypes/session-view/<path>`. Start with `src/index.css` (the Light and Dark tokens and the text styles), `src/components/ui/` and `src/leaf/`; `NOTES.md` there names the libraries it is built with.
- **Screenshots**: `a-wide-*.png` in the main checkout's `references/snapshots/2026-12-24/session-view-prototype/`. They are local only, so a worktree reaches them through the main checkout's path.

The Window's visual design follows Variant A with no deviation. Where building it as Variant A draws it meets a genuine technical conflict, tell Daniel before diverging, and add the deviation he approves to this list with its date:

- A Folder+ icon, not `+`, adds a Project in the sidebar.
- Stop sits on a Harness Request's card (point 3 of #10's resolution).
- Rewound Turns are hidden, not dimmed, as [Which decisions on driving a Harness and on the Session Record that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/28) changed it.

A part Variant A does not draw is built from `@dm-bench/ui`'s parts in its tokens, and Daniel sees it before its ticket is done.

## The screenshot check

Before reporting done on a change to what the Window draws:

1. Run `pnpm shots`. It plays recordings through real Hosts into the Window's page and saves each state it knows in Light and in Dark, at 1440 × 900, into `.shots/`.
2. Open every shot the change touches next to its `a-wide-*.png`, in both schemes, and fix each difference.
3. A state the change adds to the Window gets its own shot in `programs/window/shots/shots.browser.test.ts`.

Your report names the shots you compared.
