/**
 * The Snapshots of a Turn's Working Folder and the list of its changes, behind the Host's
 * connection: a real Host on a throwaway Data Folder, the real `git` on a repository in a
 * throwaway folder, and a recording of the real Claude Code played where the Agent SDK would
 * deliver its messages. The test writes, edits and deletes the files itself while the Turn is
 * held where its message reaches the Agent SDK; time passes on the test clock only, apart from
 * the connection's own pings and time limits and the `git` the Host runs.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { coreMigrations, databaseFileName, startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import {
  ChangesUnavailable,
  NoSnapshot,
  SessionId,
  SessionItemId,
  TurnId,
} from "@dm-bench/core/shapes";
import type { SessionUpdate, TurnChangeLines, Turn } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, FileSystem, Option, Queue, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, recordedSettings, replayRecording } from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const plainTextAnswer = "plain-text-answer";
const stoppedTurn = "stopped-turn";
const failingTurn = "failing-turn";

const throwawayFolder = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  }).pipe(Effect.provide(NodeFileSystem.layer));

// The test's own `git` names no repository of the program that runs the tests, as a hook that
// runs them would, and reads neither the user's nor the system's settings.
const testsGitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Someone",
  GIT_AUTHOR_EMAIL: "someone@example.com",
  GIT_COMMITTER_NAME: "Someone",
  GIT_COMMITTER_EMAIL: "someone@example.com",
};

const gitIn = (folder: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", args, {
    cwd: folder,
    env: testsGitEnvironment,
    encoding: "utf8",
    timeout: 30_000,
  });

/** A repository in a throwaway folder, with the files given in its one commit. */
const repository = (files: Readonly<Record<string, string | Uint8Array>>, commit = true) =>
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

/** What a user sees of the repository with Git, apart from DM Bench's own refs. */
const repositoryState = (folder: string) => ({
  index: readFileSync(join(folder, ".git", "index")).toString("base64"),
  status: gitIn(folder, "--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all"),
  head: gitIn(folder, "symbolic-ref", "HEAD") + gitIn(folder, "rev-parse", "HEAD"),
  stash: gitIn(folder, "stash", "list"),
  refs: gitIn(folder, "for-each-ref", "--format=%(refname) %(objectname)")
    .split("\n")
    .filter((line) => !line.startsWith("refs/dm-bench/")),
});

const benchRefs = (folder: string) =>
  gitIn(folder, "for-each-ref", "--format=%(refname) %(objectname)", "refs/dm-bench/")
    .split("\n")
    .filter((line) => line.length > 0);

/**
 * The recording's Agent SDK, which holds each Turn where its message reaches it until the
 * test lets it go on.
 */
const heldSdk = Effect.fnUntraced(function* (sdk: AgentSdk) {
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
    /** Waits until the message reached the Agent SDK, changes the files, and lets it go on. */
    changing: (change: () => void) =>
      Effect.gen(function* () {
        yield* Deferred.await(handed);
        change();
        yield* Deferred.succeed(goOn, undefined);
      }),
  };
});

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [claudeCodeAdapter({ sdk })] });

// The connection's pings and its time limits run on real time, as they do in the Window, so
// that moving the test clock on does not time the connection out.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

/** A Client that follows a Session, and the updates it received so far. */
const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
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

type Follower = Effect.Success<ReturnType<typeof follow>>;

const turnsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn]));

const lastTurn = (updates: ReadonlyArray<SessionUpdate>): Turn | undefined =>
  [...turnsIn(updates).values()].at(-1);

const playUntil = Effect.fnUntraced(function* (
  follower: Follower,
  done: (updates: ReadonlyArray<SessionUpdate>) => boolean,
) {
  yield* follower.takeWaiting;
  while (!done(follower.updates)) {
    yield* TestClock.adjust("100 millis");
    yield* follower.takeWaiting;
  }
});

const ended = (updates: ReadonlyArray<SessionUpdate>) => (lastTurn(updates)?.end ?? null) !== null;

const streaming = (updates: ReadonlyArray<SessionUpdate>) =>
  updates.some((update) =>
    update.items.some((item) => item.content._tag === "AnswerText" && item.closing === null),
  );

/** Takes the updates that come until the last Turn has both its Snapshots. */
const untilAfterSnapshot = Effect.fnUntraced(function* (follower: Follower) {
  while ((lastTurn(follower.updates)?.snapshots?.after ?? null) === null) {
    yield* follower.next;
  }
});

const startSession = Effect.fnUntraced(function* (
  client: HostClient,
  folder: string,
  recording: string,
) {
  const project = yield* client.ProjectForFolder({ folder });
  const { id } = yield* client.StartSession({ projectId: project.id });
  const { permissionMode, plan } = recordedSettings(recording);
  yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
  return id;
});

/**
 * A Turn of the recording in a Session of the folder, which changes the files with `change`
 * once its message reached the Agent SDK, played to its end, and on until its list arrives
 * when `listed` says so. With `stop`, the Turn is stopped as the user does once its answer
 * streams.
 */
const turnIn = Effect.fnUntraced(function* (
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
  const sessionId = yield* startSession(client, folder, recording);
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

const listOf = (turn: Turn | undefined) =>
  turn?.changes?.files.map((file) => [
    file.path,
    file.change,
    file.lines?.added ?? null,
    file.lines?.removed ?? null,
  ]);

const totalsOf = (turn: Turn | undefined) =>
  turn?.changes === null || turn?.changes === undefined
    ? undefined
    : [turn.changes.fileCount, turn.changes.added, turn.changes.removed];

const commitOf = (outcome: { readonly _tag: string; readonly commit?: string } | undefined) =>
  outcome?._tag === "SnapshotTaken" ? (outcome.commit ?? "") : "";

const committed = {
  "a.txt": "one\ntwo\nthree\n",
  "b.txt": "bee\n",
  "c.txt": "see\nsea\n",
  ".gitignore": "*.log\n",
};

describe("the Snapshots of a Turn and the list of its changes", () => {
  it.effect(
    "a Turn in a repository records two Snapshots and lists a new, a changed, a deleted and a binary file, one it committed and one untracked, with their counts and the totals, and none it did not change",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        // Changed and not committed before the Turn.
        writeFileSync(join(folder, "b.txt"), "bee\nbuzz\n");

        const { turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "a.txt"), "one\n2\nthree\n");
          rmSync(join(folder, "c.txt"));
          writeFileSync(join(folder, "n.txt"), "new\nlines\n");
          writeFileSync(join(folder, "bin.dat"), Uint8Array.from([0, 1, 2, 0, 255, 254]));
          writeFileSync(join(folder, "ignored.log"), "left out\n");
          writeFileSync(join(folder, "committed.txt"), "kept\n");
          gitIn(folder, "add", "committed.txt");
          gitIn(folder, "commit", "--quiet", "--no-verify", "--message", "The Turn's own commit");
        });

        assert.strictEqual(turn?.end?.reason, "completed");
        assert.strictEqual(turn?.snapshots?.before._tag, "SnapshotTaken");
        assert.strictEqual(turn?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(listOf(turn), [
          ["a.txt", "changed", 1, 1],
          ["bin.dat", "new", null, null],
          ["c.txt", "deleted", 0, 2],
          ["committed.txt", "new", 1, 0],
          ["n.txt", "new", 2, 0],
        ]);
        assert.deepStrictEqual(totalsOf(turn), [5, 4, 3]);
      }),
  );

  it.effect(
    "leaves the status, the index byte for byte, HEAD, the branches, the stash and every other ref as they were, runs no hook, and lists nothing for a Turn that changed nothing",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        gitIn(folder, "branch", "feature");
        writeFileSync(join(folder, "a.txt"), "stashed\n");
        gitIn(folder, "stash", "push", "--quiet");
        writeFileSync(join(folder, "b.txt"), "changed and not staged\n");
        writeFileSync(join(folder, "staged.txt"), "staged\n");
        gitIn(folder, "add", "staged.txt");
        writeFileSync(join(folder, "untracked.txt"), "untracked\n");
        const marker = join(yield* throwawayFolder("dm-bench-snapshot-hooks-"), "ran");
        const hooks = ["reference-transaction", "post-index-change", "pre-commit", "post-commit"];
        for (const hook of hooks) {
          const file = join(folder, ".git", "hooks", hook);
          writeFileSync(file, `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
          chmodSync(file, 0o755);
        }
        const before = repositoryState(folder);

        const { sessionId, turn } = yield* turnIn(folder, () => {});

        assert.deepStrictEqual(repositoryState(folder), before);
        assert.isFalse(existsSync(marker));
        assert.deepStrictEqual(listOf(turn), []);
        assert.deepStrictEqual(totalsOf(turn), [0, 0, 0]);
        assert.deepStrictEqual(
          benchRefs(folder).map((line) => line.split(" ")),
          [
            [
              `refs/dm-bench/snapshots/${sessionId}/${turn?.id}/after`,
              commitOf(turn?.snapshots?.after ?? undefined),
            ],
            [
              `refs/dm-bench/snapshots/${sessionId}/${turn?.id}/before`,
              commitOf(turn?.snapshots?.before),
            ],
          ],
        );
        for (const commit of [turn?.snapshots?.before, turn?.snapshots?.after ?? undefined]) {
          assert.strictEqual(
            gitIn(folder, "log", "-1", "--format=%an <%ae>%n%cn <%ce>", commitOf(commit)),
            "DM Bench <dm-bench@localhost>\nDM Bench <dm-bench@localhost>\n",
          );
        }
      }),
  );

  it.effect(
    "tells the list to a subscribed Client as one numbered change after the one that saved the Turn's end",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);

        const { follower, turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "n.txt"), "new\n");
        });

        const changes = follower.updates.filter((update) => update._tag === "SessionChange");
        const endedIn = changes.findIndex((update) =>
          update.turns.some((saved) => saved.end !== null),
        );
        const listedIn = changes.filter((update) =>
          update.turns.some((saved) => saved.changes !== null),
        );
        assert.isAtLeast(endedIn, 0);
        assert.strictEqual(listedIn.length, 1);
        const [listing] = listedIn;
        assert.isNull(changes[endedIn]?.turns[0]?.changes ?? null);
        assert.strictEqual(
          listing === undefined ? -1 : numberOf(listing),
          numberOf(changes[endedIn] ?? listing!) + 1,
        );
        assert.deepStrictEqual(listing?.items, []);
        assert.deepStrictEqual(listOf(turn), [["n.txt", "new", 1, 0]]);
      }),
  );

  it.effect("a Turn the user stopped gets its list", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);

      const { turn } = yield* turnIn(
        folder,
        () => writeFileSync(join(folder, "b.txt"), "bee\nstopped\n"),
        { recording: stoppedTurn, stop: true },
      );

      assert.strictEqual(turn?.end?.reason, "interrupted");
      assert.deepStrictEqual(listOf(turn), [["b.txt", "changed", 1, 0]]);
    }),
  );

  it.effect("a Turn that failed gets its list", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);

      const { turn } = yield* turnIn(
        folder,
        () => writeFileSync(join(folder, "b.txt"), "bee\nfailed\n"),
        { recording: failingTurn },
      );

      assert.strictEqual(turn?.end?.reason, "failed");
      assert.deepStrictEqual(listOf(turn), [["b.txt", "changed", 1, 0]]);
    }),
  );

  it.effect(
    "a repository without its index file, and one without a commit, still give their Snapshots",
    () =>
      Effect.gen(function* () {
        const withoutIndex = yield* repository(committed);
        rmSync(join(withoutIndex, ".git", "index"));
        const withoutCommit = yield* repository({ "a.txt": "one\n" }, false);

        const first = yield* turnIn(withoutIndex, () => {
          writeFileSync(join(withoutIndex, "n.txt"), "new\n");
        });
        const second = yield* turnIn(withoutCommit, () => {
          writeFileSync(join(withoutCommit, "a.txt"), "one\ntwo\n");
        });

        assert.deepStrictEqual(listOf(first.turn), [["n.txt", "new", 1, 0]]);
        assert.isFalse(existsSync(join(withoutIndex, ".git", "index")));
        assert.deepStrictEqual(listOf(second.turn), [["a.txt", "changed", 1, 0]]);
        assert.strictEqual(gitIn(withoutCommit, "rev-list", "--all", "--count"), "2\n");
      }),
  );

  it.effect(
    "leaves no index file of its own in the Data Folder, also after a capture that failed; the Turn runs, records that it failed, and tries its second Snapshot",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const unreadable = join(folder, "unreadable.txt");
        writeFileSync(unreadable, "no one may read this\n");
        chmodSync(unreadable, 0o000);

        const { dataFolder, turn } = yield* turnIn(folder, () => chmodSync(unreadable, 0o644));
        const taken = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "n.txt"), "new\n");
        });

        assert.strictEqual(turn?.end?.reason, "completed");
        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "failed" }));
        assert.strictEqual(turn?.snapshots?.after?._tag, "SnapshotTaken");
        assert.isNull(turn?.changes ?? null);
        assert.deepStrictEqual(listOf(taken.turn), [["n.txt", "new", 1, 0]]);
        for (const data of [dataFolder, taken.dataFolder]) {
          const indexes = join(data, "snapshot-indexes");
          assert.deepStrictEqual(existsSync(indexes) ? readdirSync(indexes) : [], []);
        }
      }),
  );

  it.effect(
    "a file in the Data Folder where the index files go gives no Snapshot, and the Turn runs as always",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        writeFileSync(join(dataFolder, "snapshot-indexes"), "in the way\n");

        const { turn } = yield* turnIn(folder, () => {}, { dataFolder });

        assert.strictEqual(turn?.end?.reason, "completed");
        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "failed" }));
        assert.isNull(turn?.changes ?? null);
      }),
  );

  it.effect("lists a tracked file the repository's index assumes unchanged", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      gitIn(folder, "update-index", "--assume-unchanged", "a.txt");
      const before = repositoryState(folder);

      const { turn } = yield* turnIn(folder, () => {
        writeFileSync(join(folder, "a.txt"), "one\ntwo\nthree\nfour\n");
      });

      assert.deepStrictEqual(listOf(turn), [["a.txt", "changed", 1, 0]]);
      assert.strictEqual(repositoryState(folder).index, before.index);
    }),
  );

  it.effect(
    "a stop sent as the Turn starts, while its first Snapshot is taken, ends it with its list",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        const client = yield* connect(yield* hostOn(dataFolder, replayRecording(stoppedTurn)));
        const sessionId = yield* startSession(client, folder, stoppedTurn);
        const follower = yield* follow(client, sessionId);
        const [message = ""] = recordedMessages(stoppedTurn);

        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: message,
        });
        yield* client.StopTurn({ sessionId });
        yield* playUntil(follower, ended);
        yield* untilAfterSnapshot(follower);

        const turn = lastTurn(follower.updates);
        assert.strictEqual(turn?.end?.reason, "interrupted");
        assert.deepStrictEqual(listOf(turn), []);
      }),
  );

  it.effect(
    "in a folder that is no Git repository, and with no `git` on the search path, the Turn runs as always, records which it was, and has no list",
    () =>
      Effect.gen(function* () {
        const plain = yield* throwawayFolder("dm-bench-snapshot-plain-");
        const folder = yield* repository(committed);
        const emptySearchPath = yield* throwawayFolder("dm-bench-snapshot-no-git-");

        const outside = yield* turnIn(plain, () => writeFileSync(join(plain, "n.txt"), "new\n"), {
          listed: false,
        });
        const withoutGit = yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            const searchPath = process.env["PATH"];
            process.env["PATH"] = emptySearchPath;
            return searchPath;
          }),
          () => turnIn(folder, () => {}, { listed: false }),
          (searchPath) =>
            Effect.sync(() => {
              process.env["PATH"] = searchPath;
            }),
        );

        for (const [{ turn }, reason] of [
          [outside, "notARepository"],
          [withoutGit, "gitMissing"],
        ] as const) {
          assert.strictEqual(turn?.end?.reason, "completed");
          assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason }));
          assert.isNull(turn?.snapshots?.after ?? null);
          assert.isNull(turn?.changes ?? null);
        }
        assert.deepStrictEqual(benchRefs(folder), []);
      }),
  );

  it.effect("the list is there after the Host restarts", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
      const { sessionId, turn } = yield* Effect.scoped(
        turnIn(folder, () => writeFileSync(join(folder, "n.txt"), "new\n"), { dataFolder }),
      );

      const reopened = yield* Effect.scoped(
        Effect.gen(function* () {
          const client = yield* connect(
            yield* hostOn(dataFolder, replayRecording(plainTextAnswer)),
          );
          return yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
        }),
      );

      const whole = Option.getOrThrow(reopened);
      assert.deepStrictEqual(whole.turns, turn === undefined ? [] : [turn]);
      assert.deepStrictEqual(listOf(whole.turns[0]), [["n.txt", "new", 1, 0]]);
    }),
  );

  it.effect("a Data Folder saved by spec 3 opens, with its Turns without Snapshots", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
      // Spec 3's DM Bench knew the first fourteen migrations.
      const project = yield* Effect.scoped(
        Effect.gen(function* () {
          const client = yield* connect(
            yield* startHost({
              dataFolder,
              port: 0,
              access,
              modules: [],
              migrations: coreMigrations.slice(0, 14),
            }),
          );
          return yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        }),
      );
      const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
      const db = new DatabaseSync(join(dataFolder, databaseFileName));
      db.prepare("INSERT INTO sessions (id, project_id, changed_at) VALUES (?, ?, 1)").run(
        sessionId,
        project.id,
      );
      db.prepare(
        `INSERT INTO harness_conversations (id, session_id, harness, conversation_id)
         VALUES ('a-conversation', ?, 'claude-code', NULL)`,
      ).run(sessionId);
      db.prepare(
        `INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at, end_reason)
         VALUES ('a-turn', ?, 'a-conversation', 1000, 2000, 'completed')`,
      ).run(sessionId);
      db.close();

      const opened = yield* Effect.scoped(
        Effect.gen(function* () {
          const client = yield* connect(
            yield* hostOn(dataFolder, replayRecording(plainTextAnswer)),
          );
          return yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
        }),
      );

      const [saved] = Option.getOrThrow(opened).turns;
      assert.strictEqual(saved?.end?.reason, "completed");
      assert.isNull(saved?.snapshots ?? null);
      assert.isNull(saved?.changes ?? null);
    }),
  );
});

/** Each file of an answer with its runs of lines, each line as its sign and its text. */
const linesIn = (answer: TurnChangeLines) =>
  answer.files.map((file) => ({
    path: file.path,
    held: file.held,
    hunks: file.hunks.map((hunk) => [
      hunk.oldStart,
      hunk.newStart,
      hunk.lines.map((line) => `${line.sign}${line.text}`),
    ]),
  }));

const numbered = (count: number, line: (at: number) => string) =>
  Array.from({ length: count }, (_, at) => `${line(at)}\n`).join("");

describe("the lines of a Turn's changes", () => {
  it.effect(
    "come for a new, a changed and a deleted file with their line numbers, and without lines for a binary one",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository({
          ...committed,
          "long.txt": numbered(20, (at) => `line ${at + 1}`),
        });

        const { client, sessionId, turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "a.txt"), "one\n2\nthree\n");
          rmSync(join(folder, "c.txt"));
          writeFileSync(join(folder, "n.txt"), "new\nlines\n");
          writeFileSync(join(folder, "bin.dat"), Uint8Array.from([0, 1, 2, 0, 255, 254]));
          writeFileSync(
            join(folder, "long.txt"),
            numbered(20, (at) => (at === 9 ? "the tenth" : `line ${at + 1}`)),
          );
        });
        const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.deepStrictEqual(linesIn(answer), [
          { path: "a.txt", held: "whole", hunks: [[1, 1, [" one", "-two", "+2", " three"]]] },
          { path: "bin.dat", held: "binary", hunks: [] },
          { path: "c.txt", held: "whole", hunks: [[1, 0, ["-see", "-sea"]]] },
          {
            path: "long.txt",
            held: "whole",
            hunks: [
              [
                7,
                7,
                [
                  " line 7",
                  " line 8",
                  " line 9",
                  "-line 10",
                  "+the tenth",
                  " line 11",
                  " line 12",
                  " line 13",
                ],
              ],
            ],
          },
          { path: "n.txt", held: "whole", hunks: [[0, 1, ["+new", "+lines"]]] },
        ]);
      }),
  );

  it.effect("a file past 2,000 lines or past 100,000 characters comes cut and says so", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);

      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        writeFileSync(
          join(folder, "many.txt"),
          numbered(2500, (at) => `${at}`),
        );
        writeFileSync(
          join(folder, "wide.txt"),
          numbered(500, () => "x".repeat(399)),
        );
        writeFileSync(join(folder, "one-line.txt"), `${"y".repeat(100_001)}\n`);
      });
      const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

      const [many, oneLine, wide] = answer.files;
      const linesOf = (file: typeof many) => (file?.hunks ?? []).flatMap((hunk) => hunk.lines);
      assert.strictEqual(many?.held, "cut");
      assert.strictEqual(linesOf(many).length, 2000);
      assert.strictEqual(linesOf(many).at(-1)?.text, "1999");
      assert.strictEqual(wide?.held, "cut");
      assert.strictEqual(linesOf(wide).length, 250);
      assert.strictEqual(oneLine?.held, "cut");
      assert.deepStrictEqual(linesOf(oneLine), []);
    }),
  );

  it.effect("an answer past 5 MB gives the files after that without lines, and each says so", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const files = Array.from({ length: 45 }, (_, at) => `f${String(at).padStart(2, "0")}.txt`);

      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        for (const file of files) {
          // A backslash and a quote take two bytes each in the answer's encoding, é two in UTF-8.
          writeFileSync(
            join(folder, file),
            numbered(1900, (at) => `${file} ${at} `.padEnd(50, String.raw`\"é`)),
          );
        }
      });
      const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

      const held = answer.files.map((file) => file.held);
      const firstLeftOut = held.indexOf("leftOut");
      assert.isAbove(firstLeftOut, 20);
      assert.deepStrictEqual(held.slice(0, firstLeftOut), Array(firstLeftOut).fill("whole"));
      assert.deepStrictEqual(held.slice(firstLeftOut), Array(45 - firstLeftOut).fill("leftOut"));
      for (const file of answer.files.slice(firstLeftOut)) {
        assert.deepStrictEqual(file.hunks, []);
      }
      assert.isAtMost(Buffer.byteLength(JSON.stringify(answer)), 5 * 1024 * 1024);
    }),
  );

  it.effect(
    "a file a folder of the same name took the place of shows its own lines only, and a blank line kept as it was keeps the line numbers after it, whatever the repository's settings",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository({
          ...committed,
          foo: "a file\n",
          "blank.txt": "one\n\nthree\nfour\n",
        });
        gitIn(folder, "config", "diff.suppressBlankEmpty", "true");

        const { client, sessionId, turn } = yield* turnIn(folder, () => {
          rmSync(join(folder, "foo"));
          mkdirSync(join(folder, "foo"));
          writeFileSync(join(folder, "foo", "bar.txt"), "in the folder\n");
          writeFileSync(join(folder, "blank.txt"), "one\n\nthree\n4\n");
        });
        const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.deepStrictEqual(linesIn(answer), [
          {
            path: "blank.txt",
            held: "whole",
            hunks: [[1, 1, [" one", " ", " three", "-four", "+4"]]],
          },
          { path: "foo", held: "whole", hunks: [[1, 0, ["-a file"]]] },
          { path: "foo/bar.txt", held: "whole", hunks: [[0, 1, ["+in the folder"]]] },
        ]);
      }),
  );

  it.effect(
    "a file whose text is not UTF-8 says its lines were not read, and a character beyond 16 bits counts as one",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);

        const { client, sessionId, turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "latin.txt"), Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
          // 600 lines of 160 emoji and an end of line: 96,600 characters, 192,600 UTF-16 units.
          writeFileSync(
            join(folder, "emoji.txt"),
            numbered(600, () => "😀".repeat(160)),
          );
        });
        const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.deepStrictEqual(
          answer.files.map((file) => [
            file.path,
            file.held,
            file.hunks.flatMap((hunk) => hunk.lines).length,
          ]),
          [
            ["emoji.txt", "whole", 600],
            ["latin.txt", "unread", 0],
          ],
        );
      }),
  );

  it.effect("a stop of the Host while a file's lines are read ends the `git` that reads them", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
      const { sessionId, turn } = yield* Effect.scoped(
        turnIn(folder, () => writeFileSync(join(folder, "n.txt"), "new\n"), { dataFolder }),
      );
      // A `git` that hands every run to the real one, but holds a patch's read open and
      // tells its process id through a named pipe, which the test reads without a clock.
      const wrapper = yield* throwawayFolder("dm-bench-snapshot-holding-git-");
      const told = join(wrapper, "told");
      execFileSync("mkfifo", [told]);
      const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
      writeFileSync(
        join(wrapper, "git"),
        `#!/bin/sh\ncase " $* " in *" -p "*) echo $$ > "${told}"; exec sleep 600;; esac\nexec "${realGit}" "$@"\n`,
      );
      chmodSync(join(wrapper, "git"), 0o755);

      const held = yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          const searchPath = process.env["PATH"];
          process.env["PATH"] = `${wrapper}:${searchPath ?? ""}`;
          return searchPath;
        }),
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              // The Host stops while its Client still waits for the answer.
              const hostScope = yield* Scope.fork(yield* Effect.scope);
              const host = yield* hostOn(dataFolder, replayRecording(plainTextAnswer)).pipe(
                Scope.provide(hostScope),
              );
              const client = yield* connect(host);
              yield* client
                .ChangesOfTurn({ sessionId, turnId: turn!.id })
                .pipe(Effect.ignore, Effect.forkScoped);
              const pid = Number((yield* Effect.promise(() => readFile(told, "utf8"))).trim());
              yield* Scope.close(hostScope, Exit.void);
              return pid;
            }),
          ),
        (searchPath) =>
          Effect.sync(() => {
            process.env["PATH"] = searchPath;
          }),
      );

      assert.isAbove(held, 0);
      assert.throws(() => process.kill(held, 0), /ESRCH/u);
    }),
  );

  it.effect("after the Turn's refs were removed by hand, the changes are no longer available", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);

      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        writeFileSync(join(folder, "n.txt"), "new\n");
      });
      for (const line of benchRefs(folder)) {
        gitIn(folder, "update-ref", "-d", line.split(" ")[0] ?? "");
      }
      const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id }).pipe(Effect.flip);
      const unknown = yield* client
        .ChangesOfTurn({ sessionId, turnId: TurnId.make("no-such-turn") })
        .pipe(Effect.flip);

      assert.deepStrictEqual(answer, new ChangesUnavailable({ turnId: turn!.id }));
      assert.deepStrictEqual(
        unknown,
        new ChangesUnavailable({ turnId: TurnId.make("no-such-turn") }),
      );
    }),
  );
});
