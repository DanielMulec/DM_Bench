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

- **Markdown: Streamdown 2.8** (made for streamed text, and the one shadcn's docs point to). It closes unfinished Markdown and renders finished blocks once. Its own styling is switched off; shadcn's `typeset.css` styles the text.
- **Diffs: own renderer, about 100 lines, on shadcn's Shiki highlighter.** The recording already carries line patches, so no diff needs computing. `@pierre/diffs`, which T3 Code and Orca use, brings side-by-side view, workers and a shadow root; that seemed too much for blocks inside a scrolling list on a phone. Not compared by running it. Colouring runs 40 lines at a time so that a long diff does not hold up a frame.
- **Long lists: virtua 0.56.** Small, measures row heights itself, corrects the position when rows above change. Following the end while text streams is our own code (`leaf/session-list.tsx`). shadcn's MessageScroller was looked at and left out: its items use `content-visibility` and stay mounted, and B has about 1020 rows at ×5, many of them diffs.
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

- Two edits to one file in a Turn show as two sets of hunks, not as one combined diff.

## Second pass: the gaps closed

- **First load.** `pnpm build` now runs `scripts/prepare-recording.ts`, which writes two files the page needs: the finished Session, and the lines for the live replay, fetched only when someone starts it. It stops if the shortened lines give another Session than the full recording. The syntax highlighter is now a script of its own, loaded once code is in view.

  | | before | after |
  | --- | --- | --- |
  | Recording, first load | 5.76 MB, 861 kB sent | 1.27 MB, 316 kB sent |
  | Main script | 1.43 MB, 446 kB sent | 1.26 MB, 392 kB sent |
  | Added when live starts | nothing | 3.38 MB, 518 kB sent |

  "Sent" is what `pnpm preview` puts on the wire. The highlighter (167 kB, 54 kB sent) still loads right after the first draw when code is in view. What is left in the main script is mostly React, Base UI and Streamdown with its Markdown parsers, all needed for the first draw.
- **`check-records.py` in Turn 2** has its diff, +68 −9, labelled "diff rebuilt from the folder, not from the harness". `scripts/rebuild-shell-diffs.ts` takes it from the scratch clone (`3019689` to `3e7b2ab`). Checked: running the recorded command on the old file gives the clone's file byte for byte. It was the only project file a shell command edited; the generated pages under `site/`, which git ignores, are not shown.
- **Line numbers before a change is allowed** are the real ones for all 15 edits. They come from `originalFile` in the recorded results, the file as it was right before each edit. DM Bench would have to read the file itself at that moment.
- **Stop** ends the running Turn and the replay. The Turn then looks like the interrupted one in the recording (Turn 10): "You stopped this Turn", and "stopped after" with the time. A running tool call or subagent shows "stopped", and a Harness Request nobody answered goes away. The tokens are those of the finished model calls so far; the price is left out, because only the Harness knows it. Between two Turns, while only subagents work, Stop stops them. In A there is no Stop while a Harness Request takes the place of the message box; that is A's design and stays.
- **New Session** opens an empty Session in the Project of the open Session, with the message box and its Harness Options. It appears in the sidebar and takes its title from the first message. Pressed again, it returns to the one that is still empty and puts the cursor in the message box.
- **Sending** adds the message as the first item of a new Turn, marked "not sent: prototype". While a Turn works, the message goes into that Turn, drawn like the two recorded examples. When only a subagent is still running, no Turn is working, so it becomes a new Turn. Enter sends and Shift+Enter starts a line; on a touch screen Enter starts a line. A text beginning with "/" is drawn as a Slash Command. Messages and drafts survive a change of variant and are gone after a reload; restarting the live replay drops the ones sent in it.
- **Attach** adds the same drawn screenshot each time, with a button to remove it. There is no file picker.
- **The suggested message** goes into the message box, after any text already there, and disappears once a message is sent.
- **Copy** falls back to `document.execCommand("copy")` where the browser offers no clipboard API, as over plain http. The button turns into a check mark for two seconds, and in A the time next to it reads "Copied". Checked at http://<Tailscale address of the Mac>:5199, where the page has no clipboard API.
- **Whole live runs**, Turn 1 to the end at 16×, about 84 s each. Nothing broke, so nothing had to be fixed. Headless Chrome on the MacBook, no throttling; the frame meter read every 4.5 s, and every frame counted as well:

  | Variant, width | meter: longest frame | meter: over 50 ms | frames in the run | longest of them |
  | --- | --- | --- | --- | --- |
  | B, 1440 px | 33 ms | 0 | 5050 | 33 ms |
  | B, 412 px | 33 ms | 0 | 5054 | 33 ms |
  | A, 412 px | 33 ms | 0 | 5053 | 33 ms |
  | C, 1440 px | 33 ms | 0 | 5052 | 33 ms |
  | C, 412 px | 33 ms | 0 | 5055 | 33 ms |

  A at 1440 px was not run whole. Chrome reports "ResizeObserver loop completed with undelivered notifications" during a run (95 to about 320 times); it is a notice, and no frame was late because of it.
- **Search for more dead controls:** a script clicked every button in reach, in each variant at both widths. Only choices already picked, such as the open Session, change nothing.
- **Found besides:** `length=5` did nothing in the made-up Session and now repeats it. Length and Rewound are hidden in the prototype bar where they have no effect. Picked Harness Options no longer carry over to the next Session. A sidebar entry without content shows its own title and is in the URL.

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

Nothing was run on the Pixel 6, in either pass; that is the test this prototype is for.
