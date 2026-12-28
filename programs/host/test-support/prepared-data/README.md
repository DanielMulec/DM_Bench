# The prepared data

`dm-bench.sqlite` is a Host's database as DM Bench saved it at commit `53cf893f4cb29faa50244142f0a2e4452ac42d73` (`53cf893`), the end of Spec 1: five recorded migrations, one Project, one Session, and in it one message with its answer. The launch test (`scripts/launch-test.ts`) starts the built app on a copy of it, so that every start has to bring data of an early DM Bench up to date; the Host program's tests open it too.

It is never made again when the format moves on: it stands for data that an early version saved.

## What it holds

- Migrations 1 to 5: `projects-and-sessions`, `host-id-and-session-dates`, `session-records`, `resume-positions-and-turn-usage`, `subagents-of-session-items`.
- The Project for the folder `/Users/someone/code/prepared-project`, a made-up path: the script makes no such folder, and nothing needs it.
- The Session `c7eb1422-41fd-4c51-948d-5a15796da536`, untitled, with one completed Turn: the message of the recording `plain-text-answer` and the answer that recording plays, the heading "Teas" and the rest.

## How it was saved

On 28 December 2026, in a throwaway worktree of `53cf893` that was removed afterwards:

1. `git worktree add --detach <throwaway folder>/checkout 53cf893`, then `pnpm install --frozen-lockfile --ignore-scripts` in it. The switch kept the install from setting up Git hooks and browsers for a worktree that only ran this script; a worktree to work in gets a plain `pnpm install`, as `AGENTS.md` says.
2. The script below saved as `programs/host/save-prepared-data.ts` in that worktree, so that it reaches the packages and the Host program's test Modules of that commit.
3. `pnpm exec node save-prepared-data.ts <throwaway folder>/dm-bench.sqlite` in `programs/host`, on the Node 24.24.0 that commit pins. It printed the ids above.

The run of 28 December was handed an empty folder made by `mktemp -d` as its Data Folder; the script below makes that throwaway folder itself, so that it can never be pointed at a Data Folder in use. It is otherwise the script that ran.

The script starts the Host of that commit on a new throwaway Data Folder, with the Harness Adapter playing the recording, asks it as a Client for the Project, starts a Session, sends the recorded message, waits until the Turn has ended, and stops the Host before it copies the database:

```ts
import { connectToHost } from "@dm-bench/core/client";
import { databaseFileName, startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Redacted, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argv } from "node:process";

import { plainTextAnswer, recordedMessage, replayingHostModules } from "./test-support/modules.ts";

const [savedTo] = argv.slice(2);
if (savedTo === undefined) {
  throw new Error("Usage: node save-prepared-data.ts <file to save to>");
}
const dataFolder = mkdtempSync(join(tmpdir(), "dm-bench-prepared-data-"));
const access = Redacted.make("the-access-of-the-run-that-saves-the-prepared-data");

const program = Effect.gen(function* () {
  const host = yield* startHost({
    dataFolder,
    port: 0,
    access,
    modules: replayingHostModules(plainTextAnswer),
  });
  const client = yield* connectToHost({ url: host.url, access });
  const project = yield* client.ProjectForFolder({
    folder: "/Users/someone/code/prepared-project",
  });
  const session = yield* client.StartSession({ projectId: project.id });
  yield* client.SendMessage({
    sessionId: session.id,
    itemId: SessionItemId.make(randomUUID()),
    text: recordedMessage(plainTextAnswer),
  });
  yield* client.OpenSession({ sessionId: session.id }).pipe(
    Stream.takeUntil((update) => update.turns.some((turn) => turn.end !== null)),
    Stream.runDrain,
  );
  return { project: project.id, session: session.id };
}).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

const saved = await Effect.runPromise(program);
copyFileSync(join(dataFolder, databaseFileName), savedTo);
console.log(JSON.stringify(saved));
```
