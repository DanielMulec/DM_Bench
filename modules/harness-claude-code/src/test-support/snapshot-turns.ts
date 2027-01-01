import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { OwedWorkKind, RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate, Turn } from "@dm-bench/core/shapes";
import { Deferred, Effect, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../host.ts";
import type { AgentSdk } from "../host.ts";
import { recordedMessages, replayRecording } from "../recordings.ts";
import { withoutTrust } from "./adapters.ts";
import { startSession } from "./next-message.ts";
import { gitIn, throwawayFolder } from "./throwaway-folders.ts";

const plainTextAnswer = "plain-text-answer";
const fixtureCommandMillis = 10_000;

export const access = Redacted.make("the-windows-access-for-this-test");

export const repository = (files: Readonly<Record<string, string | Uint8Array>>, commit = true) =>
  Effect.gen(function* () {
    const folder = yield* throwawayFolder("dm-bench-snapshot-repository-");
    gitIn(folder, "init", "--quiet", "--initial-branch=main");
    for (const [path, content] of Object.entries(files)) {
      writeFileSync(join(folder, path), content);
    }
    if (commit) {
      gitIn(folder, "add", "--all");
      gitIn(folder, "commit", "--quiet", "--message", "The first commit");
    }
    return folder;
  });

export const benchRefs = (folder: string) =>
  gitIn(folder, "for-each-ref", "--format=%(refname) %(objectname)", "refs/dm-bench/")
    .split("\n")
    .filter((line) => line.length > 0);

export const heldSdk = Effect.fnUntraced(function* (sdk: AgentSdk) {
  const handed = yield* Deferred.make<void>();
  const goOn = yield* Deferred.make<void>();
  const held: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.andThen(
        Effect.andThen(Deferred.succeed(handed, undefined), Deferred.await(goOn)),
        sdk.query(params),
      ),
  };
  return {
    sdk: held,
    changing: (change: () => void) =>
      Effect.gen(function* () {
        yield* Deferred.await(handed);
        change();
        yield* Deferred.succeed(goOn, undefined);
      }),
  };
});

export const hostOn = (
  dataFolder: string,
  sdk: AgentSdk,
  owedWork: ReadonlyArray<OwedWorkKind> = [],
) =>
  startHost({
    dataFolder,
    port: 0,
    access,
    modules: [{ ...withoutTrust(claudeCodeAdapter({ sdk })), owedWork }],
  });

export const connect = (host: RunningHost) =>
  TestClock.withLive(connectToHost({ url: host.url, access }));

export const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const takeWaiting = Effect.gen(function* () {
    updates.push(...(yield* Queue.clear(received)));
  });
  const next = Effect.gen(function* () {
    updates.push(yield* Queue.take(received));
  });
  return { updates, takeWaiting, next };
});

export type Follower = Effect.Success<ReturnType<typeof follow>>;

export const turnsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn]));

export const lastTurn = (updates: ReadonlyArray<SessionUpdate>): Turn | undefined =>
  [...turnsIn(updates).values()].at(-1);

export const playUntil = Effect.fnUntraced(function* (
  follower: Follower,
  done: (updates: ReadonlyArray<SessionUpdate>) => boolean,
) {
  yield* follower.takeWaiting;
  while (!done(follower.updates)) {
    yield* TestClock.adjust("100 millis");
    yield* follower.takeWaiting;
  }
});

export const ended = (updates: ReadonlyArray<SessionUpdate>) =>
  (lastTurn(updates)?.end ?? null) !== null;

export const secondSettled = (updates: ReadonlyArray<SessionUpdate>) =>
  (lastTurn(updates)?.snapshots?.after ?? null) !== null;

export const streaming = (updates: ReadonlyArray<SessionUpdate>) =>
  updates.some((update) =>
    update.items.some((item) => item.content._tag === "AnswerText" && item.closing === null),
  );

export const untilAfterSnapshot = Effect.fnUntraced(function* (follower: Follower) {
  while (!secondSettled(follower.updates)) {
    yield* follower.next;
  }
});

export const turnIn = Effect.fnUntraced(function* (
  folder: string,
  change: () => void,
  options: {
    readonly recording?: string;
    readonly stop?: boolean;
    readonly listed?: boolean;
    readonly dataFolder?: string;
  } = {},
) {
  const recording = options.recording ?? plainTextAnswer;
  const dataFolder = options.dataFolder ?? (yield* throwawayFolder("dm-bench-snapshot-data-"));
  const held = yield* heldSdk(replayRecording(recording));
  const client = yield* connect(yield* hostOn(dataFolder, held.sdk));
  const sessionId = yield* startSession(client, recording, folder);
  const follower = yield* follow(client, sessionId);
  const [message = ""] = recordedMessages(recording);
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: message });
  yield* held.changing(change);
  if (options.stop === true) {
    yield* playUntil(follower, streaming);
    yield* client.StopTurn({ sessionId });
  }
  yield* playUntil(follower, ended);
  if (options.listed !== false) {
    yield* untilAfterSnapshot(follower);
  }
  return { client, dataFolder, sessionId, follower, turn: lastTurn(follower.updates) };
});

export const listOf = (turn: Turn | undefined) =>
  turn?.changes?.files.map((file) => [
    file.path,
    file.change,
    file.lines?.added ?? null,
    file.lines?.removed ?? null,
  ]);

export const totalsOf = (turn: Turn | undefined) =>
  turn?.changes === null || turn?.changes === undefined
    ? undefined
    : [turn.changes.fileCount, turn.changes.added, turn.changes.removed];

export const commitOf = (
  outcome: { readonly _tag: string; readonly commit?: string } | undefined,
) => (outcome?._tag === "SnapshotTaken" ? (outcome.commit ?? "") : "");

export const committed = {
  "a.txt": "one\ntwo\nthree\n",
  "b.txt": "bee\n",
  "c.txt": "see\nsea\n",
  ".gitignore": "*.log\n",
};

const realGit = execFileSync("which", ["git"], {
  encoding: "utf8",
  timeout: fixtureCommandMillis,
}).trim();

export const withGit = <A, E, R>(script: string, use: (folder: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const wrapper = yield* throwawayFolder("dm-bench-snapshot-git-");
    writeFileSync(
      join(wrapper, "git"),
      `#!/bin/sh\nrealGit="${realGit}"\nfolder="${wrapper}"\n${script}\n`,
    );
    chmodSync(join(wrapper, "git"), 0o755);
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        const searchPath = process.env["PATH"];
        process.env["PATH"] = `${wrapper}:${searchPath ?? ""}`;
        return searchPath;
      }),
      () => use(wrapper),
      (searchPath) =>
        Effect.sync(() => {
          process.env["PATH"] = searchPath;
        }),
    );
  });

export const callsNotedIn = (wrapper: string): number => {
  const noted = join(wrapper, "called");
  return existsSync(noted) ? readFileSync(noted, "utf8").length : 0;
};
