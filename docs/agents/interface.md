# The Window's look: Variant A, and the screenshot check

For the agent that plans or builds anything the Window draws: a spec, a ticket, a component, a style.

## The design

Variant A, "answer first", of the session view prototype is the design. Daniel chose it on 25 December 2026, in [What the session view looks like](https://github.com/DanielMulec/DM_Bench/issues/10).

- **Code**: the branch `origin/prototype/session-view`, folder `prototypes/session-view/`, never merged. Read it with `git show origin/prototype/session-view:prototypes/session-view/<path>`. Start with `src/index.css` (the Light and Dark tokens and the text styles), `src/components/ui/` and `src/leaf/`; `NOTES.md` there names the libraries it is built with.
- **Screenshots**: `a-wide-*.png` in the main checkout's `references/snapshots/2026-12-24/session-view-prototype/`. They are local only, so a worktree reaches them through the main checkout's path.

The Window's visual design follows Variant A with no deviation. Where building it as Variant A draws it meets a genuine technical conflict, tell Daniel before diverging. A part Variant A does not draw is built from `@dm-bench/ui`'s parts in its tokens, and Daniel sees it before its ticket is done. Record what he approves of either kind in `docs/agents/interface-approvals.md`, with its date.

`docs/agents/interface-approvals.md` holds every deviation and every further part he has approved, by area of the Window: read the area you change.

## The screenshot check

Before reporting done on a change to what the Window draws:

1. Run `pnpm shots`. It plays recordings through real Hosts into the Window's page and saves each state it knows in Light and in Dark, at 1100 × 800, the size the Shell opens the Window at, apart from a short Window and some narrow ones, into `.shots/`.
2. Open every shot the change touches, in both schemes, next to the `a-wide-*.png` that draws the same state, or for a state Variant A does not draw, next to the one that draws its parts (the sidebar, the message box, a card, a Turn). Two differences are accepted: the width of the whole picture, 1440 × 900 there and 1100 × 800 here, and what `docs/agents/interface-approvals.md` records for the area. Fix each other one, also in the width of a part.
3. A state the change adds to the Window gets its own shot in `programs/window/shots/shots.browser.test.ts`, named by that state alone, such as `settings-page-off`, with no number in front.

Your report names the shots you compared.
