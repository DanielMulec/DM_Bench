# Session view prototype (throwaway)

Three variants of the session view, switchable via `?variant=`, replaying a recorded Claude Code session.

The question it answers: **what does a Session look like in DM Bench?** This is throwaway code on the branch `prototype/session-view`; nothing here is meant to reach `main`.

## The recording

`public/fixture.jsonl` is not in git. It is a redacted recording of one Claude Code run made on 2026-12-24 with the Claude Agent SDK (11,596 lines, 5.7 MB). It stays out of git until its content is cleared for publishing. Copy it in once:

```sh
cp ~/Projekte/dm-bench-scratch/session-view-capture/fixture.jsonl public/
```

Its shape is described in `references/snapshots/2026-12-24/session-view-capture/report.md` in the main checkout.
