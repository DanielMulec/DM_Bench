# Notes

Progress log, newest last. Screenshots: `references/snapshots/2026-12-24/session-view-prototype/` in the main checkout.

- 21:40 Folder and README created.
- 21:50 Data layer: `src/session/`. `recording.ts` turns recorded lines into Turns and Session Items, `replay.ts` runs both modes through it, `made-up.ts` holds the hand-written Session and the sidebar, `select.ts` what the variants ask of a Session.
- 21:58 Variant A and the prototype bar.
- 22:01 Variant B.
- 22:03 Variant C.
- 22:12 Live at ×5 dropped frames in B (38 frames over 50 ms in 20 s, longest 633 ms, CPU throttled 6×), because every draw rebuilt the rows of all 65 Turns. Rows of Turns that did not change are now built once; the same run then had none over 50 ms.
- 22:28 Final screenshots and measurements.

## Does every recorded message show up

Yes. A count over the whole recording gives 11,596 read messages for 11,596 lines, each mapped to a Session Item or to a state; none lands in an unknown row. Messages that only change a state (`thinking_tokens`, `session_state_changed`, `system/init`, `task_progress` and the like, 1,249 in all) are listed per Turn in its usage details, with their count, what they change, and the first one raw. In A that is the "…" under an answer, in B the line that ends a Turn, in C the header of the work pane.

## Libraries, and why

- **Markdown: Streamdown 2.8** (react-markdown's successor for streams, the one shadcn's docs point to). It closes unfinished Markdown and renders finished blocks once. Its own styling is switched off; shadcn's `typeset.css` styles the text.
- **Diffs: own renderer, about 100 lines, on shadcn's Shiki highlighter.** The recording already carries line patches, so no diff needs computing. `@pierre/diffs`, which T3 Code and Orca use, brings side-by-side view, workers and a shadow root; that seemed too much for blocks inside a scrolling list on a phone. Not compared by running it. Colouring runs 40 lines at a time so that a long diff does not hold up a frame.
- **Long lists: virtua 0.56.** Small, measures row heights itself, corrects the position when rows above change. Following the end while text streams is our own code (`leaf/session-list.tsx`). shadcn's MessageScroller was looked at and left out: its items use `content-visibility` and stay mounted, and B has well over a thousand rows at ×5.
- **shadcn/ui, Base UI style (nova)**: trace, code-block, bubble, message, questionnaire, sheet, dropdown-menu, button, collapsible. shadcn's AI Elements are now patterns made of these parts, not a package; A's work lines follow the Tool, Reasoning and Queue patterns.
- **Oxc React Compiler**: works with `react({ compiler: true })`; the built bundle contains its memo cache. Its effect was not measured against a build without it.

## Made up or assumed

- Rewound: Turns 8 and 9, the web research and the Turn its subagent started. In the live replay they count as rewound once Turn 10 begins.
- Harness Options and their descriptions, the sidebar, the made-up Session.
- New text is drawn at most every 50 ms; the recording delivers deltas in bursts.
- Quiet stretches are replayed as recorded, up to 48 s long. 4× or 16×, or the hand, gets past them.
- C shows every text Claude writes on the left, with the ones between steps dimmed. Moving them to the work pane would make text jump across the page as soon as a tool call follows it.
- "Finished, unread" exists only in made-up sidebar entries.

## Known weak spots

- Files changed by a shell command have no diff in the recording. `scripts/check-records.py` was edited that way in Turn 2, so it is missing from the changed files.
- Before a file change is allowed, its diff has line numbers starting at 1; the real ones come with the result.
- Two edits to one file in a Turn show as two sets of hunks, not as one combined diff.
- The message box, Stop, New Session, attach and the suggested message do nothing.
- Copy buttons do nothing on the phone: browsers offer no clipboard over plain http.
- The first load reads 5.7 MB and the script is 1.4 MB (452 kB gzipped).
- With `length=5` the made-up Session stays at its own length.

## Measured

Headless Chrome on the MacBook, production build, 412 × 915, 20 s each, live from Turn 6 at 4×. "Meter" is the highest pair the bar showed in four readings, 5 s apart.

| Variant, length | no throttling | CPU throttled 6× |
| --- | --- | --- |
| A ×1 | max 33 ms, 0 over 50 | max 83 ms, 2 over 50 |
| A ×5 | max 17 ms, 0 over 50 | max 67 ms, 1 over 50 |
| B ×1 | max 33 ms, 0 over 50 | max 83 ms, 1 over 50 |
| B ×5 | max 17 ms, 0 over 50 | max 83 ms, 2 over 50 |
| C ×1 | max 33 ms, 0 over 50 | max 67 ms, 2 over 50 |
| C ×5 | max 17 ms, 0 over 50 | max 50 ms, 1 over 50 |

Scrolling up through the finished Session at ×5 with touch gestures, about 6 s. Frames over 50 ms in the whole run, and the longest:

| Variant | no throttling | CPU throttled 6× |
| --- | --- | --- |
| A | 0, 50 ms | 2, 100 ms |
| B | 1, 50 ms | 5, 117 ms |
| C | 0, 50 ms | 2, 150 ms |

Nothing was run on the Pixel 6; that is the test this prototype is for.
