# Session view prototype (throwaway)

Three variants of the session view, switchable via `?variant=`, replaying a recorded Claude Code session.

The question it answers: **what does a Session look like in DM Bench?** This is throwaway code on the branch `prototype/session-view`; nothing here is meant to reach `main`. `NOTES.md` holds what was built, chosen and measured.

## Start it

```sh
pnpm install
pnpm build && pnpm preview   # the build to judge smoothness with
pnpm dev                     # the same page with live reload, slower
```

Both listen on port 5199 on all interfaces: http://localhost:5199 on the Mac, http://<Tailscale address of the Mac>:5199 on the phone over Tailscale. Only one of the two can run at a time.

## The variants

| | Name | Where the work lives |
| --- | --- | --- |
| A | Answer first | behind one line per finished Turn; diffs in a panel on the right |
| B | Everything in the line | in the line itself, in the order it happened; no side panel |
| C | Conversation and work side by side | in a second pane, one Turn at a time; on the phone a second tab |

The yellow bar is not part of any design. `←` and `→` switch the variant. In the live replay it can pause, start again and hold at the next Harness Request (the hand). An answer button in a Harness Request plays the answer that was recorded, whichever button it is. Its two numbers are the longest frame and the count of frames over 50 ms in the last five seconds.

Everything the bar switches is in the URL: `variant`, `session` (`recorded`, `made-up`, a new one such as `new-1-dm-bench`, or another sidebar entry), `mode` (`finished`, `live`), `turn`, `speed` (1, 4, 16), `length` (1, 5), `rewound` (`hidden`, `fold`, `dimmed`), `theme`.

## The recording

`recording/fixture.jsonl` is not in git. It is a redacted recording of one Claude Code run made on 2026-12-24 with the Claude Agent SDK (11,596 lines, 5.7 MB). It stays out of git until its content is cleared for publishing. Copy it in once:

```sh
mkdir -p recording
cp ~/Projekte/dm-bench-scratch/session-view-capture/fixture.jsonl recording/
node scripts/rebuild-shell-diffs.ts   # the one diff the recording lacks, from the scratch clone
```

`pnpm build` and `pnpm dev` turn it into the files under `public/recording/` that the page loads. They stay out of git too.

Its shape is described in `references/snapshots/2026-12-24/session-view-capture/report.md` in the main checkout.
