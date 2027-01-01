import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { coreMigrations, databaseFileName, owedWorkKind, startHost } from "@dm-bench/core/host";
import type { OwedWorkKind, RunningHost } from "@dm-bench/core/host";
import {
  ChangesUnavailable,
  NoSnapshot,
  SessionId,
  SessionItemId,
  TurnId,
  TurnSnapshots,
} from "@dm-bench/core/shapes";
import type { ChangedTurns, SessionUpdate, TurnChangeLines, Turn } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Logger,
  Option,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect";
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
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, replayRecording } from "./recordings.ts";
import { withoutTrust } from "./test-support/adapters.ts";
import { stoppingAtTheNextMessage } from "./test-support/stopping.ts";
import { startSession } from "./test-support/next-message.ts";
import { gitIn, throwawayFolder } from "./test-support/throwaway-folders.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const plainTextAnswer = "plain-text-answer";
const stoppedTurn = "stopped-turn";
const secondTurn = "second-turn";
const failingTurn = "failing-turn";

const fixtureCommandMillis = 10_000;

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

const hostRunsGit = (): boolean =>
  execFileSync("/bin/ps", ["-A", "-o", "ppid=,args="], {
    encoding: "utf8",
    timeout: fixtureCommandMillis,
  })
    .split("\n")
    .some((line) => {
      const [, parent, command = ""] = /^\s*(\d+)\s+(.*)$/u.exec(line) ?? [];
      return Number(parent) === process.pid && /(?:^|[\s/])git(?:\s|$)/u.test(command);
    });

const untilRefsAre = Effect.fnUntraced(function* (
  client: HostClient,
  folder: string,
  count: number,
) {
  const there = () =>
    count === 0 ? benchRefs(folder).length === 0 : benchRefs(folder).length >= count;
  for (let asked = 0; !there() || hostRunsGit(); asked += 1) {
    if (asked > 100_000) {
      return yield* Effect.die(new Error(`The repository did not come to ${count} refs.`));
    }
    yield* client.DescribeHost();
  }
  yield* client.DescribeHost();
});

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
    changing: (change: () => void) =>
      Effect.gen(function* () {
        yield* Deferred.await(handed);
        change();
        yield* Deferred.succeed(goOn, undefined);
      }),
  };
});

const hostOn = (dataFolder: string, sdk: AgentSdk, owedWork: ReadonlyArray<OwedWorkKind> = []) =>
  startHost({
    dataFolder,
    port: 0,
    access,
    modules: [{ ...withoutTrust(claudeCodeAdapter({ sdk })), owedWork }],
  });

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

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

const secondSettled = (updates: ReadonlyArray<SessionUpdate>) =>
  (lastTurn(updates)?.snapshots?.after ?? null) !== null;

const streaming = (updates: ReadonlyArray<SessionUpdate>) =>
  updates.some((update) =>
    update.items.some((item) => item.content._tag === "AnswerText" && item.closing === null),
  );

const untilAfterSnapshot = Effect.fnUntraced(function* (follower: Follower) {
  while (!secondSettled(follower.updates)) {
    yield* follower.next;
  }
});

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

        const { follower } = yield* turnIn(folder, () => {}, { dataFolder, listed: false });
        yield* playUntil(follower, secondSettled);

        const turn = lastTurn(follower.updates);
        assert.strictEqual(turn?.end?.reason, "completed");
        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "failed" }));
        assert.deepStrictEqual(turn?.snapshots?.after, new NoSnapshot({ reason: "failed" }));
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
        const sessionId = yield* startSession(client, stoppedTurn, folder);
        const follower = yield* follow(client, sessionId);
        const [message = ""] = recordedMessages(stoppedTurn);

        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: message,
        });
        yield* client.StopTurn({ sessionId });
        yield* untilRefsAre(client, folder, 1);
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
      yield* Effect.scoped(
        startHost({
          dataFolder,
          port: 0,
          access,
          modules: [],
          migrations: coreMigrations.slice(0, 14),
        }),
      );
      const sessionId = SessionId.make("a1000000-0000-4000-8000-000000000000");
      const db = new DatabaseSync(join(dataFolder, databaseFileName));
      db.prepare("INSERT INTO projects (id, folder) VALUES ('a-project', ?)").run(
        "/Users/someone/code/app",
      );
      db.prepare(
        "INSERT INTO sessions (id, project_id, changed_at) VALUES (?, 'a-project', 1)",
      ).run(sessionId);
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
    "come for a new, a changed and a deleted file with their line numbers, and without lines for a binary one, with the Turn's list as saved",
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
        assert.deepStrictEqual(answer.changes, turn?.changes);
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
      const wrapper = yield* throwawayFolder("dm-bench-snapshot-holding-git-");
      const told = join(wrapper, "told");
      execFileSync("mkfifo", [told], { timeout: fixtureCommandMillis });
      const realGit = execFileSync("which", ["git"], {
        encoding: "utf8",
        timeout: fixtureCommandMillis,
      }).trim();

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

const realGit = execFileSync("which", ["git"], {
  encoding: "utf8",
  timeout: fixtureCommandMillis,
}).trim();

const logged: Array<string> = [];
const loggedWhole: Array<ReadonlyArray<unknown>> = [];
const keepLogged = Logger.make(({ message }) => {
  const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
  loggedWhole.push(parts);
  logged.push(parts.map(String).join(" "));
});

const refsStayed = () =>
  logged.filter((line) => line.startsWith("The refs of a deleted Session's Snapshots stay."))
    .length;

const withGit = <A, E, R>(script: string, use: (folder: string) => Effect.Effect<A, E, R>) =>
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

const gateIn = (wrapper: string) =>
  Effect.sync(() => {
    for (const pipe of ["told", "go"]) {
      execFileSync("mkfifo", [join(wrapper, pipe)], { timeout: fixtureCommandMillis });
    }
    return {
      told: Effect.promise(() => readFile(join(wrapper, "told"), "utf8")),
      goOn: Effect.promise(() => writeFile(join(wrapper, "go"), "go\n")),
    };
  });

const snapshottedTurnIn = Effect.fnUntraced(function* (client: HostClient, folder: string) {
  const sessionId = yield* startSession(client, plainTextAnswer, folder);
  const follower = yield* follow(client, sessionId);
  const [message = ""] = recordedMessages(plainTextAnswer);
  const refs = benchRefs(folder).length;
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: message });
  yield* untilRefsAre(client, folder, refs + 1);
  yield* playUntil(follower, ended);
  yield* untilAfterSnapshot(follower);
  return lastTurn(follower.updates)?.id;
});

const cutTurn = Effect.gen(function* () {
  const folder = yield* repository(committed);
  const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
  const held = yield* heldSdk(replayRecording(stoppedTurn));
  const run = yield* Scope.make();
  const client = yield* connect(yield* hostOn(dataFolder, held.sdk).pipe(Scope.provide(run)));
  yield* client.ChangeBenchSettings({ continueCutTurns: false });
  const sessionId = yield* startSession(client, stoppedTurn, folder);
  const follower = yield* follow(client, sessionId);
  const [message = ""] = recordedMessages(stoppedTurn);
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: message });
  yield* held.changing(() => writeFileSync(join(folder, "b.txt"), "bee\ncut\n"));
  yield* playUntil(follower, streaming);
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
  return { dataFolder, folder, sessionId };
});

const changeDatabase = (dataFolder: string, change: (db: DatabaseSync) => void) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { timeout: 5000 });
  change(db);
  db.close();
};

const turnLeftToTheLook = Effect.gen(function* () {
  const folder = yield* repository(committed);
  const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
  const { sessionId, turn } = yield* Effect.scoped(
    turnIn(folder, () => writeFileSync(join(folder, "n.txt"), "new\n"), { dataFolder }),
  );
  changeDatabase(dataFolder, (db) => {
    db.exec("UPDATE turns SET changes = NULL, snapshots = json_set(snapshots, '$.after', NULL)");
    db.prepare(
      `INSERT INTO owed_work (session_id, kind, piece)
       VALUES (?, 'standingSnapshot', json_object('turn', ?))`,
    ).run(sessionId, turn?.id ?? "");
  });
  return { dataFolder, folder, sessionId };
});

const hangingGit = `exec sleep 600`;

const oweIn = (
  dataFolder: string,
  sessionId: SessionId,
  { kind, saved }: { readonly kind: string; readonly saved: string },
) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { timeout: 5000 });
  db.prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)").run(
    sessionId,
    kind,
    saved,
  );
  db.close();
};

const nextTryIn = (dataFolder: string, tried: number): number | undefined => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { timeout: 5000 });
  const at = db
    .prepare("SELECT available_at FROM owed_work WHERE tries = ? AND available_at IS NOT NULL")
    .get(tried)?.["available_at"];
  db.close();
  return typeof at === "number" ? at : undefined;
};

const callsNotedIn = (wrapper: string): number => {
  const noted = join(wrapper, "called");
  return existsSync(noted) ? readFileSync(noted, "utf8").length : 0;
};

const noteQueryStarts = (sdk: AgentSdk) => {
  const startedAt: Array<number> = [];
  const readAt: Array<number> = [];
  const noted: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        startedAt.push(clock.currentTimeMillisUnsafe());
        async function* prompt() {
          for await (const message of params.prompt) {
            readAt.push(clock.currentTimeMillisUnsafe());
            yield message;
          }
        }
        return yield* sdk.query({ ...params, prompt: prompt() });
      }),
  };
  return { sdk: noted, startedAt, readAt };
};

const endedTurnIn = Effect.fnUntraced(function* (
  client: HostClient,
  folder: string,
  recording = plainTextAnswer,
) {
  const sessionId = yield* startSession(client, recording, folder);
  const follower = yield* follow(client, sessionId);
  const [message = ""] = recordedMessages(recording);
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: message });
  yield* playUntil(follower, ended);
  return { sessionId, follower, turn: lastTurn(follower.updates) };
});

const reasonOf = (turn: Turn | undefined) =>
  turn?.snapshots?.before._tag === "NoSnapshot" ? turn.snapshots.before.reason : null;

const snapshotCommitsOf = (folder: string) =>
  gitIn(folder, "cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)")
    .split("\n")
    .flatMap((line) => {
      const [id = "", type] = line.split(" ");
      if (type !== "commit") {
        return [];
      }
      const turn = /^Turn: (.+)$/mu.exec(gitIn(folder, "cat-file", "commit", id))?.[1];
      return turn === undefined ? [] : [turn];
    });

describe("the Snapshots of a Turn at the edges", () => {
  it.effect(
    "with a `git` that does not return, a Turn starts when the clock passes 5 seconds, without a first Snapshot and recording why, and without a list",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const noted = noteQueryStarts(replayRecording(plainTextAnswer));

        const { turn } = yield* withGit(hangingGit, () =>
          Effect.gen(function* () {
            const client = yield* connect(
              yield* hostOn(yield* throwawayFolder("dm-bench-snapshot-data-"), noted.sdk),
            );
            return yield* endedTurnIn(client, folder);
          }).pipe(Effect.scoped),
        );

        assert.strictEqual(noted.startedAt.length, 1);
        assert.isAtLeast(noted.startedAt[0] ?? 0, 5000);
        assert.isBelow(noted.startedAt[0] ?? Infinity, 6000);
        assert.strictEqual(turn?.end?.reason, "completed");
        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "timedOut" }));
        assert.isNull(turn?.snapshots?.after ?? null);
        assert.isNull(turn?.changes ?? null);
        assert.deepStrictEqual(benchRefs(folder), []);
      }),
  );

  it.effect(
    "after two timeouts in a row in one folder, the next Turn there tries no first Snapshot, and one more than 5 minutes later tries again",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const elsewhere = yield* repository(committed);

        const reasons = yield* withGit(hangingGit, () =>
          Effect.gen(function* () {
            const client = yield* connect(
              yield* hostOn(
                yield* throwawayFolder("dm-bench-snapshot-data-"),
                replayRecording(plainTextAnswer),
              ),
            );
            const first = yield* endedTurnIn(client, folder);
            const second = yield* endedTurnIn(client, folder);
            const paused = yield* endedTurnIn(client, folder);
            const otherFolder = yield* endedTurnIn(client, elsewhere);
            yield* TestClock.adjust("5 minutes");
            const later = yield* endedTurnIn(client, folder);
            const pausedAgain = yield* endedTurnIn(client, folder);
            yield* TestClock.adjust("5 minutes");
            const together = yield* Effect.all(
              [endedTurnIn(client, folder), endedTurnIn(client, folder)],
              { concurrency: "unbounded" },
            );
            return {
              inTurn: [first, second, paused, otherFolder, later, pausedAgain].map(({ turn }) =>
                reasonOf(turn),
              ),
              together: together
                .map(({ turn }) => reasonOf(turn) ?? "")
                .toSorted((a, b) => a.localeCompare(b)),
            };
          }).pipe(Effect.scoped),
        );

        assert.deepStrictEqual(reasons.inTurn, [
          "timedOut",
          "timedOut",
          "paused",
          "timedOut",
          "timedOut",
          "paused",
        ]);
        assert.deepStrictEqual(reasons.together, ["paused", "timedOut"]);
      }),
  );

  it.effect(
    "a capture that finishes after its Turn gave up on it writes its objects, keeps no ref and is not the Turn's Snapshot",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" add "*)`,
          `  if [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { late, next, turn } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const client = yield* connect(
              yield* hostOn(
                yield* throwawayFolder("dm-bench-snapshot-data-"),
                replayRecording(plainTextAnswer),
              ),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* client.SendMessage({
              sessionId,
              itemId: SessionItemId.make(randomUUID()),
              text: message,
            });
            yield* gate.told;
            yield* playUntil(follower, ended);
            const given = lastTurn(follower.updates);
            yield* gate.goOn;
            const following = yield* snapshottedTurnIn(client, folder);
            const whole = Option.getOrThrow(
              yield* client.OpenSession({ sessionId }).pipe(Stream.runHead),
            );
            return { late: whole.turns[0], next: following, turn: given };
          }).pipe(Effect.scoped),
        );

        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "timedOut" }));
        assert.deepStrictEqual(late?.snapshots?.before, new NoSnapshot({ reason: "timedOut" }));
        assert.isNull(late?.changes ?? null);
        assert.deepStrictEqual(
          benchRefs(folder).map((line) => line.split("/").at(-2)),
          [next ?? "", next ?? ""],
        );
        assert.include(snapshotCommitsOf(folder), turn?.id ?? "");
      }),
  );

  it.effect(
    "a first Snapshot whose ref is being written as the 5 seconds pass is not the Turn's, which starts at the limit, and its ref is removed again",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  "$realGit" "$@" || exit $?`,
          `  if [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  exit 0;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const noted = noteQueryStarts(replayRecording(plainTextAnswer));

        const { refsWhileHeld, turn } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const client = yield* connect(
              yield* hostOn(yield* throwawayFolder("dm-bench-snapshot-data-"), noted.sdk),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* client.SendMessage({
              sessionId,
              itemId: SessionItemId.make(randomUUID()),
              text: message,
            });
            yield* gate.told;
            const held = benchRefs(folder).length;
            yield* playUntil(follower, ended);
            yield* gate.goOn;
            yield* untilRefsAre(client, folder, 0);
            return { refsWhileHeld: held, turn: lastTurn(follower.updates) };
          }).pipe(Effect.scoped),
        );

        assert.strictEqual(refsWhileHeld, 1);
        assert.isAtLeast(noted.startedAt[0] ?? 0, 5000);
        assert.isBelow(noted.startedAt[0] ?? Infinity, 6000);
        assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "timedOut" }));
        assert.isNull(turn?.changes ?? null);
      }),
  );

  it.effect(
    "the next message in the Session waits for the Turn before's slow second Snapshot however long that takes, which is then its first one, while another Session's in the same folder is handed in at the first Snapshot's 5 seconds without one",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const noted = noteQueryStarts(replayRecording(secondTurn));
        const [first = "", second = ""] = recordedMessages(secondTurn);

        const { elsewhere, readWhileHeld, sentAt, turns } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
            const client = yield* connect(yield* hostOn(dataFolder, noted.sdk));
            const sessionId = yield* startSession(client, secondTurn, folder);
            const follower = yield* follow(client, sessionId);
            yield* sendWaitingForSnapshot(client, sessionId, folder, first);
            yield* playUntil(follower, ended);
            yield* gate.told;
            const at = yield* Clock.currentTimeMillis;
            const itemId = SessionItemId.make(randomUUID());
            yield* client.SendMessage({ sessionId, itemId, text: second });
            const other = yield* endedTurnIn(client, folder, secondTurn);
            yield* TestClock.adjust("20 seconds");
            yield* client.DescribeHost();
            const meanwhile = [...noted.readAt];
            yield* gate.goOn;
            yield* untilHandedOver(client, dataFolder, itemId);
            yield* playUntil(follower, (updates) => turnsIn(updates).size === 2 && ended(updates));
            return {
              elsewhere: other.turn,
              readWhileHeld: meanwhile,
              sentAt: at,
              turns: [...turnsIn(follower.updates).values()],
            };
          }).pipe(Effect.scoped),
        );

        const [before, next] = turns;
        assert.lengthOf(readWhileHeld, 2);
        assert.isAtLeast((readWhileHeld[1] ?? 0) - sentAt, 5000);
        assert.isBelow((readWhileHeld[1] ?? Infinity) - sentAt, 6000);
        assert.deepStrictEqual(
          elsewhere?.snapshots?.before,
          new NoSnapshot({ reason: "timedOut" }),
        );
        assert.lengthOf(noted.readAt, 3);
        assert.strictEqual(noted.startedAt.length, 2);
        assert.strictEqual(before?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(next?.snapshots?.before, before?.snapshots?.after);
        assert.deepStrictEqual(listOf(before), []);
      }),
  );

  it.effect(
    "a Turn the user stopped has one second Snapshot captured, whose commit is the one its ref names, with the lines of its changes",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*) echo "$*" >> "$folder/updated";; esac`,
          `case " $* " in *" commit-tree "*)`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const streamEnded = yield* Deferred.make<void>();
        const playback = replayRecording(stoppedTurn);
        const tellingItsEnd: AgentSdk = {
          ...playback,
          query: (params) =>
            Effect.andThen(
              Effect.addFinalizer(() => Deferred.succeed(streamEnded, undefined)),
              playback.query(params),
            ),
        };

        const { lines, sessionId, turn, updated } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const client = yield* connect(
              yield* hostOn(yield* throwawayFolder("dm-bench-snapshot-data-"), tellingItsEnd),
            );
            const id = yield* startSession(client, stoppedTurn, folder);
            const follower = yield* follow(client, id);
            const [message = ""] = recordedMessages(stoppedTurn);
            yield* sendWaitingForSnapshot(client, id, folder, message);
            yield* playUntil(follower, streaming);
            writeFileSync(join(folder, "n.txt"), "new\n");
            yield* client.StopTurn({ sessionId: id });
            yield* playUntil(follower, ended);
            yield* gate.told;
            yield* Deferred.await(streamEnded);
            yield* client.DescribeHost();
            writeFileSync(join(folder, "later.txt"), "after the capture began\n");
            yield* gate.goOn;
            yield* untilAfterSnapshot(follower);
            yield* untilRefsAre(client, folder, 2);
            const saved = lastTurn(follower.updates);
            const answered =
              saved === undefined
                ? assert.fail("The Session holds no Turn.")
                : yield* client.ChangesOfTurn({ sessionId: id, turnId: saved.id });
            return {
              lines: linesIn(answered),
              sessionId: id,
              turn: saved,
              updated: readFileSync(join(wrapper, "updated"), "utf8").split("\n"),
            };
          }).pipe(Effect.scoped),
        );

        assert.strictEqual(turn?.end?.reason, "interrupted");
        assert.lengthOf(
          updated.filter((line) => line.includes("/after ")),
          1,
        );
        assert.deepStrictEqual(
          benchRefs(folder).filter((line) => line.includes("/after ")),
          [
            `refs/dm-bench/snapshots/${sessionId}/${turn?.id ?? ""}/after ${commitOf(turn?.snapshots?.after ?? undefined)}`,
          ],
        );
        assert.deepStrictEqual(
          lines.map(({ hunks, path }) => [path, hunks]),
          [["n.txt", [[0, 1, ["+new"]]]]],
        );
      }),
  );

  it.effect(
    "a second Snapshot is begun once what its Session owed before is done, and what is owed after waits for it, also past 5 seconds",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        const holdingGit = [
          `case " $* " in *" add "*)`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const done = new Array<string>();
        const olderGoesOn = yield* Deferred.make<void>();
        const nothing = Schema.Struct({});
        const older = owedWorkKind({
          name: "older",
          atHostStart: "takenUpAgain",
          piece: nothing,
          carryOut: () =>
            Effect.andThen(
              Deferred.await(olderGoesOn),
              Effect.sync(() => void done.push("older")),
            ),
        });
        const younger = owedWorkKind({
          name: "younger",
          atHostStart: "takenUpAgain",
          piece: nothing,
          carryOut: () => Effect.sync(() => void done.push("younger")),
        });

        const { beforeTheOlder, whileHeld } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(plainTextAnswer), [older, younger]),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* sendWaitingForSnapshot(client, sessionId, folder, message);
            yield* playUntil(follower, streaming);
            oweIn(dataFolder, sessionId, older.owes({}));
            yield* playUntil(follower, ended);
            oweIn(dataFolder, sessionId, younger.owes({}));
            yield* TestClock.adjust("10 seconds");
            yield* untilRefsAre(client, folder, 1);
            const heldByThen = existsSync(join(wrapper, "held"));
            yield* Deferred.succeed(olderGoesOn, undefined);
            yield* gate.told;
            yield* TestClock.adjust("10 seconds");
            yield* client.DescribeHost();
            const doneByThen = [...done];
            yield* gate.goOn;
            yield* untilAfterSnapshot(follower);
            while (done.length < 2) {
              yield* client.DescribeHost();
            }
            return { beforeTheOlder: heldByThen, whileHeld: doneByThen };
          }).pipe(Effect.scoped),
        );

        assert.isFalse(beforeTheOlder);
        assert.deepStrictEqual(whileHeld, ["older"]);
        assert.deepStrictEqual(done, ["older", "younger"]);
      }),
  );

  // A capture runs `commit-tree` once, the first Snapshot's before the second's; a list runs
  // `diff-tree` twice (https://git-scm.com/docs/git-commit-tree, https://git-scm.com/docs/git-diff-tree).
  for (const { after, calls, command, failing, first, list, waits, what } of [
    {
      what: "whose commit Git fails to make once has its list after a second try",
      command: "commit-tree",
      first: 1,
      failing: 1,
      calls: 2,
      waits: [100],
      after: "SnapshotTaken",
      list: [["n.txt", "new", 1, 0]],
    },
    {
      what: "whose changes Git fails to list once has its list after a second try",
      command: "diff-tree",
      first: 0,
      failing: 1,
      calls: 3,
      waits: [100],
      after: "SnapshotTaken",
      list: [["n.txt", "new", 1, 0]],
    },
    {
      what: "whose commit Git never makes is saved as failed after five tries",
      command: "commit-tree",
      first: 1,
      failing: 99,
      calls: 5,
      waits: [100, 200, 400, 800],
      after: "NoSnapshot",
      list: undefined,
    },
    {
      what: "whose changes Git never lists is saved without its list after five tries",
      command: "diff-tree",
      first: 0,
      failing: 99,
      calls: 5,
      waits: [100, 200, 400, 800],
      after: "SnapshotTaken",
      list: undefined,
    },
  ]) {
    it.effect(`a second Snapshot ${what}, the wait between them doubling from 100 ms`, () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const failingGit = [
          `case " $* " in *" ${command} "*)`,
          `  echo >> "$folder/called"; called=$(wc -l < "$folder/called")`,
          `  first=${first}`,
          `  if [ "$called" -gt "$first" ] && [ "$called" -le $((first + ${failing})) ]; then exit 1; fi;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { called, turn, waited } = yield* withGit(failingGit, (wrapper) =>
          Effect.gen(function* () {
            const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(plainTextAnswer)),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* sendWaitingForSnapshot(client, sessionId, folder, message);
            writeFileSync(join(folder, "n.txt"), "new\n");
            const before = callsNotedIn(wrapper);
            yield* playUntil(follower, ended);
            const waitsForItsNextTry = new Array<number>();
            for (const tried of waits.keys()) {
              let next = nextTryIn(dataFolder, tried + 1);
              while (next === undefined) {
                yield* client.DescribeHost();
                next = nextTryIn(dataFolder, tried + 1);
              }
              const wait = next - (yield* Clock.currentTimeMillis);
              waitsForItsNextTry.push(wait);
              yield* TestClock.adjust(wait);
            }
            yield* untilAfterSnapshot(follower);
            return {
              called: callsNotedIn(wrapper) - before,
              turn: lastTurn(follower.updates),
              waited: waitsForItsNextTry,
            };
          }).pipe(Effect.scoped),
        );

        assert.deepStrictEqual(waited, waits);
        assert.strictEqual(called, calls);
        assert.strictEqual(turn?.snapshots?.after?._tag, after);
        assert.deepStrictEqual(listOf(turn), list);
      }),
    );
  }

  it.effect(
    "a second Snapshot whose changes Git fails to list once keeps what it captured, also where the folder was edited before the second try",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const failingOnce = [
          `case " $* " in *" update-ref "*) echo "$*" >> "$folder/updated";; esac`,
          `case " $* " in *" diff-tree "*)`,
          `  if [ ! -e "$folder/failed" ]; then : > "$folder/failed"; exit 1; fi;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { refsAtTheFailure, turn, updated } = yield* withGit(failingOnce, (wrapper) =>
          Effect.gen(function* () {
            const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(plainTextAnswer)),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* sendWaitingForSnapshot(client, sessionId, folder, message);
            writeFileSync(join(folder, "n.txt"), "new\n");
            yield* playUntil(follower, ended);
            while (nextTryIn(dataFolder, 1) === undefined) {
              yield* client.DescribeHost();
            }
            const refs = benchRefs(folder);
            writeFileSync(join(folder, "later.txt"), "after the capture\n");
            yield* TestClock.adjust("100 millis");
            yield* untilAfterSnapshot(follower);
            return {
              refsAtTheFailure: refs,
              turn: lastTurn(follower.updates),
              updated: readFileSync(join(wrapper, "updated"), "utf8").split("\n"),
            };
          }).pipe(Effect.scoped),
        );

        const after = commitOf(turn?.snapshots?.after ?? undefined);
        assert.isTrue(refsAtTheFailure.some((line) => line.endsWith(`/after ${after}`)));
        assert.deepStrictEqual(benchRefs(folder), refsAtTheFailure);
        assert.lengthOf(
          updated.filter((line) => line.includes("/after ")),
          1,
        );
        assert.deepStrictEqual(listOf(turn), [["n.txt", "new", 1, 0]]);
      }),
  );

  it.effect(
    "a next Turn that waited for the Turn before's slow second Snapshot, whose Claude Code then ends before it read the message, is handed once to a new Claude Code, and begins at that Snapshot",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  echo "$*" >> "$folder/updated"`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const stops = yield* Deferred.make<void>();
        const playback = replayRecording(secondTurn);
        const stopping = stoppingAtTheNextMessage(playback, stops, false);
        const [first = "", second = ""] = recordedMessages(secondTurn);

        const { turns, updated } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
            const client = yield* connect(yield* hostOn(dataFolder, stopping.sdk));
            const sessionId = yield* startSession(client, secondTurn, folder);
            const follower = yield* follow(client, sessionId);
            yield* sendWaitingForSnapshot(client, sessionId, folder, first);
            yield* playUntil(follower, ended);
            yield* gate.told;
            const itemId = SessionItemId.make(randomUUID());
            yield* client.SendMessage({ sessionId, itemId, text: second });
            yield* gate.goOn;
            yield* untilHandedOver(client, dataFolder, itemId);
            yield* playUntil(
              follower,
              (updates) =>
                [...turnsIn(updates).values()][1]?.snapshots?.before._tag === "SnapshotTaken",
            );
            yield* Deferred.succeed(stops, undefined);
            yield* playUntil(follower, (updates) => turnsIn(updates).size === 2 && ended(updates));
            return {
              turns: [...turnsIn(follower.updates).values()],
              updated: readFileSync(join(wrapper, "updated"), "utf8").split("\n"),
            };
          }).pipe(Effect.scoped),
        );

        const [before, next] = turns;
        assert.strictEqual(playback.queries().started, 2);
        assert.strictEqual(next?.end?.reason, "completed");
        assert.strictEqual(next?.snapshots?.before._tag, "SnapshotTaken");
        assert.deepStrictEqual(next?.snapshots?.before, before?.snapshots?.after);
        assert.deepStrictEqual(
          updated.filter((line) => line.includes(`/${next?.id ?? "-"}/before`)),
          [],
        );
      }),
  );

  it.effect(
    "a next Turn whose Claude Code ends while the Turn waits for the Turn before's slow second Snapshot, which is let go as that Claude Code's stream ends, is handed once to a new Claude Code, and begins at that Snapshot",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  echo "$*" >> "$folder/updated"`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const stops = yield* Deferred.make<void>();
        const playback = replayRecording(secondTurn);
        const stopping = stoppingAtTheNextMessage(playback, stops, false);
        const [first = "", second = ""] = recordedMessages(secondTurn);

        const { turns, updated } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
            const client = yield* connect(yield* hostOn(dataFolder, stopping.sdk));
            const sessionId = yield* startSession(client, secondTurn, folder);
            const follower = yield* follow(client, sessionId);
            yield* sendWaitingForSnapshot(client, sessionId, folder, first);
            yield* playUntil(follower, ended);
            yield* gate.told;
            const itemId = SessionItemId.make(randomUUID());
            yield* client.SendMessage({ sessionId, itemId, text: second });
            yield* Deferred.succeed(stops, undefined);
            yield* gate.goOn;
            yield* untilHandedOver(client, dataFolder, itemId);
            yield* playUntil(follower, (updates) => turnsIn(updates).size === 2 && ended(updates));
            return {
              turns: [...turnsIn(follower.updates).values()],
              updated: readFileSync(join(wrapper, "updated"), "utf8").split("\n"),
            };
          }).pipe(Effect.scoped),
        );

        const [before, next] = turns;
        assert.strictEqual(playback.queries().started, 2);
        assert.strictEqual(next?.end?.reason, "completed");
        assert.strictEqual(next?.snapshots?.before._tag, "SnapshotTaken");
        assert.deepStrictEqual(next?.snapshots?.before, before?.snapshots?.after);
        assert.deepStrictEqual(
          updated.filter((line) => line.includes(`/${next?.id ?? "-"}/before`)),
          [],
        );
      }),
  );

  it.effect(
    "with a subfolder of a repository as its Project, a Turn lists only what changed in it, each path from the Working Folder on, with its lines",
    () =>
      Effect.gen(function* () {
        const top = yield* repository({ ...committed, "beside.txt": "top\n" });
        for (const sub of ["app", "app/src", "lib"]) {
          mkdirSync(join(top, sub), { recursive: true });
        }
        writeFileSync(join(top, "app", "src", "main.ts"), "one\n");
        writeFileSync(join(top, "lib", "lib.ts"), "lib\n");
        gitIn(top, "add", "--all");
        gitIn(top, "commit", "--quiet", "--message", "Folders");
        const folder = join(top, "app");

        const { client, sessionId, turn } = yield* turnIn(folder, () => {
          writeFileSync(join(top, "app", "src", "main.ts"), "one\ntwo\n");
          writeFileSync(join(top, "app", "new.txt"), "new\n");
          writeFileSync(join(top, "lib", "lib.ts"), "lib\nchanged\n");
          writeFileSync(join(top, "lib", "added.ts"), "beside\n");
          writeFileSync(join(top, "beside.txt"), "top\nchanged\n");
          gitIn(top, "add", "lib/added.ts");
        });
        const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.deepStrictEqual(listOf(turn), [
          ["new.txt", "new", 1, 0],
          ["src/main.ts", "changed", 1, 0],
        ]);
        assert.deepStrictEqual(totalsOf(turn), [2, 2, 0]);
        assert.deepStrictEqual(linesIn(answer), [
          { path: "new.txt", held: "whole", hunks: [[0, 1, ["+new"]]] },
          { path: "src/main.ts", held: "whole", hunks: [[1, 1, [" one", "+two"]]] },
        ]);
      }),
  );

  it.effect(
    "a Project in a linked worktree, and one in a subfolder of a repository without a commit, each record two Snapshots and a list",
    () =>
      Effect.gen(function* () {
        const main = yield* repository(committed);
        const worktree = join(yield* throwawayFolder("dm-bench-snapshot-worktree-"), "linked");
        gitIn(main, "worktree", "add", "--quiet", "-b", "linked", worktree);
        const withoutCommit = yield* repository({}, false);
        mkdirSync(join(withoutCommit, "app"));
        writeFileSync(join(withoutCommit, "app", "a.txt"), "one\n");
        writeFileSync(join(withoutCommit, "beside.txt"), "beside\n");

        const linked = yield* turnIn(worktree, () => {
          writeFileSync(join(worktree, "a.txt"), "one\ntwo\nthree\nfour\n");
        });
        const unborn = yield* turnIn(join(withoutCommit, "app"), () => {
          writeFileSync(join(withoutCommit, "app", "a.txt"), "one\ntwo\n");
          writeFileSync(join(withoutCommit, "beside.txt"), "beside\nchanged\n");
        });

        for (const { turn } of [linked, unborn]) {
          assert.strictEqual(turn?.snapshots?.before._tag, "SnapshotTaken");
          assert.strictEqual(turn?.snapshots?.after?._tag, "SnapshotTaken");
        }
        assert.deepStrictEqual(listOf(linked.turn), [["a.txt", "changed", 1, 0]]);
        assert.deepStrictEqual(listOf(unborn.turn), [["a.txt", "changed", 1, 0]]);
        assert.strictEqual(benchRefs(main).length, 2);
      }),
  );

  it.effect(
    "a repository without a commit starts from its index, so a file staged there that its ignore rules name is held",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository({ ".gitignore": "*.log\n", "kept.log": "one\n" }, false);
        gitIn(folder, "add", "--force", "kept.log");

        const { turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "kept.log"), "one\ntwo\n");
          writeFileSync(join(folder, "other.log"), "ignored\n");
        });

        assert.deepStrictEqual(listOf(turn), [["kept.log", "changed", 1, 0]]);
      }),
  );

  it.effect(
    "a Project in a subfolder gets its Snapshots while a file beside it is in conflict, and its own conflict is held as the folder has it",
    () =>
      Effect.gen(function* () {
        const top = yield* repository({ "beside.txt": "base\n" });
        mkdirSync(join(top, "app"));
        writeFileSync(join(top, "app", "a.txt"), "base\n");
        gitIn(top, "add", "--all");
        gitIn(top, "commit", "--quiet", "--message", "Base");
        gitIn(top, "checkout", "--quiet", "-b", "other");
        writeFileSync(join(top, "beside.txt"), "other\n");
        writeFileSync(join(top, "app", "a.txt"), "other\n");
        gitIn(top, "commit", "--quiet", "--all", "--message", "Other");
        gitIn(top, "checkout", "--quiet", "main");
        writeFileSync(join(top, "beside.txt"), "main\n");
        writeFileSync(join(top, "app", "a.txt"), "main\n");
        gitIn(top, "commit", "--quiet", "--all", "--message", "Main");
        assert.throws(() => gitIn(top, "merge", "--quiet", "other"));
        const folder = join(top, "app");

        const { turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "a.txt"), "resolved\n");
        });

        assert.strictEqual(turn?.snapshots?.before._tag, "SnapshotTaken");
        assert.deepStrictEqual(
          listOf(turn)?.map(([path, change]) => [path, change]),
          [["a.txt", "changed"]],
        );
      }),
  );

  it.effect("a file whose name holds characters outside ASCII is listed under its name", () =>
    Effect.gen(function* () {
      const name = "Café für 日本 ü.txt";
      const folder = yield* repository({ ...committed, [name]: "one\n" });

      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        writeFileSync(join(folder, name), "one\ntwo\n");
        writeFileSync(join(folder, "ñandú.md"), "new\n");
      });
      const answer = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

      assert.deepStrictEqual(listOf(turn), [
        [name, "changed", 1, 0],
        ["ñandú.md", "new", 1, 0],
      ]);
      assert.deepStrictEqual(
        answer.files.map((file) => [file.path, file.held]),
        [
          [name, "whole"],
          ["ñandú.md", "whole"],
        ],
      );
    }),
  );

  it.effect(
    "runs no filter's command and writes nothing into `.git/lfs` as it reads the files, keeps a file a filter takes as the index holds it, and reads one of a filter no pathspec can name as it is",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository({ ...committed, "tracked.bin": "as committed\n" });
        const marker = join(yield* throwawayFolder("dm-bench-snapshot-filters-"), "ran");
        gitIn(folder, "config", "filter.probe.clean", `echo clean >> "${marker}"; cat`);
        gitIn(folder, "config", "filter.probe.required", "true");
        gitIn(folder, "config", "filter.lfs.process", `sh -c 'echo process >> "${marker}"'`);
        gitIn(folder, "config", "filter.lfs.clean", `mkdir -p .git/lfs/objects; cat`);
        gitIn(folder, "config", "filter.lfs.required", "true");
        gitIn(folder, "config", "filter.with.dots.and=sign.clean", `echo dots >> "${marker}"; cat`);
        writeFileSync(
          join(folder, ".gitattributes"),
          "*.dat filter=probe\n*.bin filter=lfs\n*.odd filter=with.dots.and=sign\n",
        );
        const indexBefore = readFileSync(join(folder, ".git", "index"));

        const { turn } = yield* turnIn(folder, () => {
          writeFileSync(join(folder, "a.dat"), "probe\n");
          writeFileSync(join(folder, "b.bin"), "large\n");
          writeFileSync(join(folder, "tracked.bin"), "changed by the Turn\n");
          writeFileSync(join(folder, "c.odd"), "odd\n");
          writeFileSync(join(folder, "plain.txt"), "plain\n");
        });

        assert.strictEqual(existsSync(marker) ? readFileSync(marker, "utf8") : "", "");
        assert.isFalse(existsSync(join(folder, ".git", "lfs")));
        assert.deepStrictEqual(listOf(turn), [
          ["c.odd", "new", 1, 0],
          ["plain.txt", "new", 1, 0],
        ]);
        assert.isTrue(readFileSync(join(folder, ".git", "index")).equals(indexBefore));
      }),
  );

  it.effect(
    "a Turn that changed more than 200 files saves the first 200 in the order of their paths, with the totals over all",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const names = Array.from({ length: 205 }, (_, at) => `f${String(at).padStart(3, "0")}.txt`);

        const { turn } = yield* turnIn(folder, () => {
          for (const name of names.toReversed()) {
            writeFileSync(join(folder, name), "one\ntwo\n");
          }
          rmSync(join(folder, "a.txt"));
        });

        assert.deepStrictEqual(
          turn?.changes?.files.map((file) => file.path),
          ["a.txt", ...names.slice(0, 199)],
        );
        assert.deepStrictEqual(totalsOf(turn), [206, 410, 3]);
      }),
  );

  it.effect(
    "a Turn cut by the Host's stop gets its second Snapshot and its list at the next start, also of what changed while the Host was stopped",
    () =>
      Effect.gen(function* () {
        const { dataFolder, folder, sessionId } = yield* cutTurn;
        writeFileSync(join(folder, "n.txt"), "while stopped\n");

        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(stoppedTurn)));
        const afterTheStart = yield* follow(back, sessionId);
        yield* untilAfterSnapshot(afterTheStart);

        const turn = lastTurn(afterTheStart.updates);
        assert.strictEqual(turn?.end?.reason, "hostStopped");
        assert.strictEqual(turn?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(listOf(turn), [
          ["b.txt", "changed", 1, 0],
          ["n.txt", "new", 1, 0],
        ]);
        assert.strictEqual(benchRefs(folder).length, 2);
      }),
  );
});

const sendWaitingForSnapshot = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  folder: string,
  text: string,
) {
  const refs = benchRefs(folder).length;
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
  yield* untilRefsAre(client, folder, refs + 1);
});

const isHandedOver = (dataFolder: string, message: SessionItemId): boolean => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { timeout: 5000 });
  const found = db
    .prepare(
      `SELECT 1 FROM session_items i JOIN turns t ON t.id = i.turn_id
         JOIN message_hand_overs h ON h.item_id = i.id
       WHERE i.id = ? AND (h.handing_at IS NOT NULL OR t.end_reason IS NOT NULL)`,
    )
    .get(message);
  db.close();
  return found !== undefined;
};

const untilHandedOver = Effect.fnUntraced(function* (
  client: HostClient,
  dataFolder: string,
  message: SessionItemId,
) {
  while (!isHandedOver(dataFolder, message)) {
    yield* client.DescribeHost();
  }
});

const sendUntilHandedOver = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  dataFolder: string,
  text: string,
) {
  const itemId = SessionItemId.make(randomUUID());
  yield* client.SendMessage({ sessionId, itemId, text });
  yield* untilHandedOver(client, dataFolder, itemId);
});

const twoTurnsOn = Effect.fnUntraced(function* (folder: string, sdk: AgentSdk) {
  const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
  const client = yield* connect(yield* hostOn(dataFolder, sdk));
  const sessionId = yield* startSession(client, secondTurn, folder);
  const follower = yield* follow(client, sessionId);
  const [first = "", second = ""] = recordedMessages(secondTurn);
  const turns = () => [...turnsIn(follower.updates).values()];
  const untilTurnEnded = (count: number) =>
    playUntil(follower, () => (turns()[count - 1]?.end ?? null) !== null);
  return {
    client,
    dataFolder,
    follower,
    sessionId,
    handOver: (which: "first" | "second") =>
      sendUntilHandedOver(client, sessionId, dataFolder, which === "first" ? first : second),
    send: (which: "first" | "second") =>
      client.SendMessage({
        sessionId,
        itemId: SessionItemId.make(randomUUID()),
        text: which === "first" ? first : second,
      }),
    turns,
    untilTurnEnded,
  };
});

const ownFirstRefsOf = (folder: string, turn: Turn | undefined) =>
  benchRefs(folder).filter((line) => line.includes(`/${turn?.id ?? "-"}/before `)).length;

const afterABrokenTurn = Effect.fnUntraced(function* (
  gitWhileBroken: string,
  brokenTurn: (
    session: Effect.Success<ReturnType<typeof twoTurnsOn>>,
    breaks: Effect.Effect<void>,
  ) => Effect.Effect<void, unknown>,
) {
  const folder = yield* repository(committed);
  const [first, second] = yield* withGit(
    `${gitWhileBroken}\nexec "$realGit" "$@"`,
    Effect.fnUntraced(function* (wrapper) {
      const broken = join(wrapper, "broken");
      const session = yield* twoTurnsOn(folder, replayRecording(secondTurn));
      yield* brokenTurn(
        session,
        Effect.sync(() => writeFileSync(broken, "")),
      );
      rmSync(broken);
      yield* TestClock.adjust("1 minute");
      writeFileSync(join(folder, "between.txt"), "between the Turns\n");
      yield* session.handOver("second");
      writeFileSync(join(folder, "n.txt"), "by the Turn\n");
      yield* session.untilTurnEnded(2);
      yield* untilAfterSnapshot(session.follower);
      return session.turns();
    }, Effect.scoped),
  );
  return { first, second, own: ownFirstRefsOf(folder, second) };
});

describe("the Snapshot before a Session's next Turn", () => {
  it.effect(
    "is the one after the Turn before, with no capture at its start, so that a file written between the two is in the next Turn's list, with its lines, and in no list of the Turn before",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const notingGit = [
          `case " $* " in *" commit-tree "* | *" add "*) echo >> "$folder/called";; esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { atTheStart, lines, turns } = yield* withGit(notingGit, (wrapper) =>
          Effect.gen(function* () {
            const session = yield* twoTurnsOn(folder, replayRecording(secondTurn));
            const { client, follower, sessionId } = session;
            yield* session.handOver("first");
            yield* session.untilTurnEnded(1);
            yield* untilAfterSnapshot(follower);
            writeFileSync(join(folder, "between.txt"), "between the Turns\n");
            const before = callsNotedIn(wrapper);
            yield* session.handOver("second");
            const called = callsNotedIn(wrapper) - before;
            writeFileSync(join(folder, "n.txt"), "by the Turn\n");
            yield* session.untilTurnEnded(2);
            yield* untilAfterSnapshot(follower);
            const [first, second] = session.turns();
            return {
              atTheStart: called,
              lines: linesIn(
                yield* client.ChangesOfTurn({ sessionId, turnId: second?.id ?? first!.id }),
              ),
              turns: [first, second],
            };
          }).pipe(Effect.scoped),
        );

        const [first, second] = turns;
        assert.strictEqual(atTheStart, 0);
        assert.strictEqual(first?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(second?.snapshots?.before, first?.snapshots?.after);
        assert.strictEqual(ownFirstRefsOf(folder, second), 0);
        assert.deepStrictEqual(listOf(first), []);
        assert.deepStrictEqual(listOf(second), [
          ["between.txt", "new", 1, 0],
          ["n.txt", "new", 1, 0],
        ]);
        assert.deepStrictEqual(lines, [
          { path: "between.txt", held: "whole", hunks: [[0, 1, ["+between the Turns"]]] },
          { path: "n.txt", held: "whole", hunks: [[0, 1, ["+by the Turn"]]] },
        ]);
      }),
  );

  it.effect(
    "is a new one after a Turn whose second Snapshot Git failed to take, and after one that was not tried as the first timed out",
    () =>
      Effect.gen(function* () {
        const failed = yield* afterABrokenTurn(
          `if [ -e "$folder/broken" ]; then case " $* " in *" commit-tree "*) exit 1;; esac; fi`,
          Effect.fnUntraced(function* (session, breaks) {
            yield* session.handOver("first");
            yield* breaks;
            yield* playUntil(session.follower, secondSettled);
          }),
        );
        const timedOut = yield* afterABrokenTurn(
          `if [ -e "$folder/broken" ]; then exec sleep 600; fi`,
          Effect.fnUntraced(function* (session, breaks) {
            yield* breaks;
            yield* session.send("first");
            yield* session.untilTurnEnded(1);
          }),
        );

        assert.deepStrictEqual(
          failed.first?.snapshots?.after,
          new NoSnapshot({ reason: "failed" }),
        );
        assert.deepStrictEqual(
          timedOut.first?.snapshots,
          new TurnSnapshots({ before: new NoSnapshot({ reason: "timedOut" }), after: null }),
        );
        for (const { own, second } of [failed, timedOut]) {
          assert.strictEqual(second?.snapshots?.before._tag, "SnapshotTaken");
          assert.strictEqual(own, 1);
          assert.deepStrictEqual(listOf(second), [["n.txt", "new", 1, 0]]);
        }
      }),
  );

  it.effect("is a new one where the ref of the one after the Turn before was removed by hand", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const session = yield* twoTurnsOn(folder, replayRecording(secondTurn));
      yield* session.handOver("first");
      yield* session.untilTurnEnded(1);
      yield* untilAfterSnapshot(session.follower);
      const [after = ""] = benchRefs(folder).filter((line) => line.includes("/after "));
      gitIn(folder, "update-ref", "-d", after.split(" ")[0] ?? "");
      writeFileSync(join(folder, "between.txt"), "between the Turns\n");
      yield* session.handOver("second");
      yield* session.untilTurnEnded(2);
      yield* untilAfterSnapshot(session.follower);

      const [, second] = session.turns();
      assert.strictEqual(ownFirstRefsOf(folder, second), 1);
      assert.deepStrictEqual(listOf(second), []);
    }),
  );

  for (const { does, looks, reason } of [
    { does: "fails", looks: `echo "error: broken" >&2; exit 1`, reason: "failed" },
    { does: "prints what is no answer", looks: `echo broken; exit 0`, reason: "failed" },
    { does: "does not end in 5 seconds", looks: `exec sleep 600`, reason: "timedOut" },
  ] as const) {
    it.effect(
      `is none where the look for the ref of the one after the Turn before ${does}, and no new one that holds what was written between the two`,
      () =>
        Effect.gen(function* () {
          const folder = yield* repository(committed);
          const git = [
            `case " $* " in *" --points-at="*) echo >> "$folder/called"; ${looks};; esac`,
            `exec "$realGit" "$@"`,
          ].join("\n");

          const { handedEarly, second } = yield* withGit(git, (wrapper) =>
            Effect.gen(function* () {
              const session = yield* twoTurnsOn(folder, replayRecording(secondTurn));
              const { client, dataFolder, sessionId } = session;
              yield* session.handOver("first");
              yield* session.untilTurnEnded(1);
              yield* untilAfterSnapshot(session.follower);
              writeFileSync(join(folder, "between.txt"), "between the Turns\n");
              const [, text = ""] = recordedMessages(secondTurn);
              const itemId = SessionItemId.make(randomUUID());
              yield* client.SendMessage({ sessionId, itemId, text });
              while (callsNotedIn(wrapper) === 0) {
                yield* client.DescribeHost();
              }
              let early = false;
              if (reason === "timedOut") {
                yield* TestClock.adjust("4900 millis");
                yield* client.DescribeHost();
                early = isHandedOver(dataFolder, itemId);
                yield* TestClock.adjust("100 millis");
              }
              yield* untilHandedOver(client, dataFolder, itemId);
              yield* session.untilTurnEnded(2);
              return { handedEarly: early, second: session.turns()[1] };
            }).pipe(Effect.scoped),
          );

          assert.isFalse(handedEarly);
          assert.strictEqual(second?.end?.reason, "completed");
          assert.deepStrictEqual(second?.snapshots?.before, new NoSnapshot({ reason }));
          assert.strictEqual(ownFirstRefsOf(folder, second), 0);
          assert.isNull(second?.changes ?? null);
        }),
    );
  }

  for (const by of ["the user's Stop", "the Host's stop"] as const) {
    it.effect(
      `is not looked for once ${by} reaches the Turn, which ends the \`git\` that looks, with no time passing`,
      () =>
        Effect.gen(function* () {
          const folder = yield* repository(committed);
          const holdingGit = [
            `case " $* " in *" --points-at="*) echo $$ > "$folder/told"; read go < "$folder/go";; esac`,
            `exec "$realGit" "$@"`,
          ].join("\n");

          const { stoppedAfter, turns } = yield* withGit(holdingGit, (wrapper) =>
            Effect.gen(function* () {
              const gate = yield* gateIn(wrapper);
              const run = yield* Scope.make();
              const session = yield* twoTurnsOn(folder, replayRecording(secondTurn)).pipe(
                Scope.provide(run),
              );
              const { client, follower, sessionId } = session;
              yield* session.handOver("first");
              yield* session.untilTurnEnded(1);
              yield* untilAfterSnapshot(follower);
              yield* session.send("second");
              yield* gate.told;
              const from = yield* Clock.currentTimeMillis;
              if (by === "the user's Stop") {
                yield* client.StopTurn({ sessionId });
                while ((session.turns()[1]?.end ?? null) === null) {
                  yield* follower.next;
                }
              }
              yield* Scope.close(run, Exit.void);
              const passed = (yield* Clock.currentTimeMillis) - from;
              return { stoppedAfter: passed, turns: session.turns() };
            }),
          );

          assert.strictEqual(stoppedAfter, 0);
          assert.isFalse(hostRunsGit());
          assert.strictEqual(
            turns[1]?.end?.reason,
            by === "the user's Stop" ? "interrupted" : undefined,
          );
          assert.isNull(turns[1]?.snapshots ?? null);
          assert.strictEqual(ownFirstRefsOf(folder, turns[1]), 0);
        }),
    );
  }

  it.effect(
    "is not waited for once the user stops the Turn, and the Turn before keeps its Snapshot and its list all the same",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { stopped, turns } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const session = yield* twoTurnsOn(folder, replayRecording(secondTurn));
            const { client, follower, sessionId } = session;
            yield* session.handOver("first");
            writeFileSync(join(folder, "n.txt"), "by the first Turn\n");
            yield* session.untilTurnEnded(1);
            yield* gate.told;
            yield* session.send("second");
            yield* client.StopTurn({ sessionId });
            while ((session.turns()[1]?.end ?? null) === null) {
              yield* follower.next;
            }
            const whileHeld = session.turns();
            yield* gate.goOn;
            while ((session.turns()[0]?.snapshots?.after ?? null) === null) {
              yield* follower.next;
            }
            return { stopped: whileHeld, turns: session.turns() };
          }).pipe(Effect.scoped),
        );

        assert.isNull(stopped[0]?.snapshots?.after ?? null);
        assert.strictEqual(stopped[1]?.end?.reason, "interrupted");
        assert.isNull(turns[1]?.snapshots ?? null);
        assert.strictEqual(turns[0]?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(listOf(turns[0]), [["n.txt", "new", 1, 0]]);
      }),
  );

  for (const { at, leaves, recording, what } of [
    {
      what: "a Turn cut by the Host's stop",
      leaves: cutTurn,
      recording: stoppedTurn,
      at: "update-ref",
    },
    {
      what: "a Turn of which only the look for a Snapshot that Git holds was left",
      leaves: turnLeftToTheLook,
      recording: plainTextAnswer,
      at: "rev-parse --verify --quiet",
    },
  ]) {
    it.effect(
      `is the one after ${what}, which a message sent at the Host's next start waits for, also past 5 seconds`,
      () =>
        Effect.gen(function* () {
          const { dataFolder, sessionId } = yield* leaves;
          const holdingGit = [
            `case " $* " in *" ${at} "*)`,
            `  if [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi;;`,
            `esac`,
            `exec "$realGit" "$@"`,
          ].join("\n");

          const { handedWhileHeld, turns } = yield* withGit(holdingGit, (wrapper) =>
            Effect.gen(function* () {
              const gate = yield* gateIn(wrapper);
              const client = yield* connect(yield* hostOn(dataFolder, replayRecording(recording)));
              const follower = yield* follow(client, sessionId);
              yield* gate.told;
              const [message = ""] = recordedMessages(recording);
              const itemId = SessionItemId.make(randomUUID());
              yield* client.SendMessage({ sessionId, itemId, text: message });
              yield* TestClock.adjust("20 seconds");
              yield* client.DescribeHost();
              const handedOver = isHandedOver(dataFolder, itemId);
              yield* gate.goOn;
              yield* untilHandedOver(client, dataFolder, itemId);
              const soFar = () => [...turnsIn(follower.updates).values()];
              yield* playUntil(follower, () => (soFar()[1]?.snapshots ?? null) !== null);
              return { handedWhileHeld: handedOver, turns: soFar() };
            }).pipe(Effect.scoped),
          );

          const [left, next] = turns;
          assert.isFalse(handedWhileHeld);
          assert.strictEqual(left?.snapshots?.after?._tag, "SnapshotTaken");
          assert.deepStrictEqual(next?.snapshots?.before, left?.snapshots?.after);
        }),
    );
  }

  const betweenTwoHosts = Effect.fnUntraced(function* (
    folder: string,
    change: (db: DatabaseSync) => void,
  ) {
    const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
    const { sessionId, turn } = yield* Effect.scoped(
      turnIn(folder, () => writeFileSync(join(folder, "n.txt"), "new\n"), { dataFolder }),
    );
    changeDatabase(dataFolder, change);
    writeFileSync(join(folder, "between.txt"), "between the Turns\n");
    const client = yield* connect(yield* hostOn(dataFolder, replayRecording(plainTextAnswer)));
    const follower = yield* follow(client, sessionId);
    yield* follower.next;
    yield* nextTurnChanging(client, follower, sessionId, dataFolder, () => {});
    const [first, second] = [...turnsIn(follower.updates).values()];
    return { first, second, turn };
  });

  it.effect(
    "is a new one in another Working Folder, also in a worktree of the same repository",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const worktree = join(yield* throwawayFolder("dm-bench-snapshot-worktree-"), "linked");
        gitIn(folder, "worktree", "add", "--quiet", "-b", "linked", worktree);

        const { first, second } = yield* betweenTwoHosts(folder, (db) =>
          db.prepare("UPDATE projects SET folder = ?").run(worktree),
        );

        assert.strictEqual(first?.snapshots?.after?._tag, "SnapshotTaken");
        assert.strictEqual(second?.snapshots?.before._tag, "SnapshotTaken");
        assert.strictEqual(ownFirstRefsOf(folder, second), 1);
        assert.deepStrictEqual(listOf(second), []);
      }),
  );

  it.effect("is the one after the Turn before a Turn that never began", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);

      const { first, second } = yield* betweenTwoHosts(folder, (db) =>
        db.exec(
          `INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at, end_reason,
             working_folder, never_began)
           SELECT 'never-began', session_id, harness_conversation_id, started_at, ended_at, 'hostStopped',
             working_folder, 1 FROM turns`,
        ),
      );

      assert.strictEqual(first?.snapshots?.after?._tag, "SnapshotTaken");
      assert.deepStrictEqual(second?.snapshots?.before, first?.snapshots?.after);
    }),
  );

  it.effect(
    "is the one after a Turn saved before Turns kept their Working Folder, which keeps its list",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);

        const { first, second, turn } = yield* betweenTwoHosts(folder, (db) => {
          db.exec("ALTER TABLE turns DROP COLUMN working_folder");
          db.exec("DELETE FROM dm_bench_migrations WHERE name = 'working-folders-of-turns'");
        });

        assert.deepStrictEqual(first, turn);
        assert.deepStrictEqual(listOf(first), [["n.txt", "new", 1, 0]]);
        assert.deepStrictEqual(second?.snapshots?.before, first?.snapshots?.after);
        assert.deepStrictEqual(listOf(second), [["between.txt", "new", 1, 0]]);
      }),
  );
});

const backgroundCommand = "background-command-finished";

const listedTurnsOf = (listed: ChangedTurns) =>
  listed.turns.map((turn) => [
    turn.number,
    turn.opening._tag === "OpenedByHarness"
      ? turn.opening.after
      : turn.opening._tag === "OpenedByMessage"
        ? turn.opening.begins
        : assert.fail("DM Bench's own message opened the Turn."),
    turn.fileCount,
    turn.added,
    turn.removed,
  ]);

const followChangedTurns = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<ChangedTurns>();
  yield* client.OpenChangedTurns({ sessionId }).pipe(
    Stream.runForEach((listed) => Queue.offer(received, listed)),
    Effect.forkScoped,
  );
  return received;
});

const nextTurnChanging = Effect.fnUntraced(function* (
  client: HostClient,
  follower: Follower,
  sessionId: SessionId,
  dataFolder: string,
  change: () => void,
) {
  const count = turnsIn(follower.updates).size;
  const [message = ""] = recordedMessages(plainTextAnswer);
  yield* sendUntilHandedOver(client, sessionId, dataFolder, message);
  change();
  yield* playUntil(follower, (updates) => turnsIn(updates).size === count + 1 && ended(updates));
  yield* untilAfterSnapshot(follower);
});

describe("the Snapshots of a Turn the Harness started and of a deleted Session", () => {
  it.effect(
    "a Turn Claude Code started by itself as a background command ended records two Snapshots and its list, and is among the Turns that changed files with what it came after",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const notingItsLooks = [
          `case " $* " in *" --points-at="*) "$realGit" "$@"; ends=$?; echo >> "$folder/called"; exit $ends;; esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");

        const { listed, turns } = yield* withGit(notingItsLooks, (wrapper) =>
          Effect.gen(function* () {
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(backgroundCommand)),
            );
            const sessionId = yield* startSession(client, backgroundCommand, folder);
            const follower = yield* follow(client, sessionId);
            const [startsTheCommand = "", meanwhile = ""] = recordedMessages(backgroundCommand);
            const soFar = () => [...turnsIn(follower.updates).values()];

            yield* sendWaitingForSnapshot(client, sessionId, folder, startsTheCommand);
            yield* playUntil(follower, () => (soFar()[0]?.end ?? null) !== null);
            yield* untilRefsAre(client, folder, 2);
            writeFileSync(join(folder, "task.txt"), "written by the command after its Turn\n");
            yield* sendUntilHandedOver(client, sessionId, dataFolder, meanwhile);
            yield* playUntil(follower, () => soFar().length >= 3);
            while (callsNotedIn(wrapper) < 2) {
              yield* client.DescribeHost();
            }
            yield* untilRefsAre(client, folder, 3);
            writeFileSync(join(folder, "n.txt"), "written by the Turn Claude Code started\n");
            yield* playUntil(follower, () => (soFar()[2]?.end ?? null) !== null);
            while ((soFar()[2]?.snapshots?.after ?? null) === null) {
              yield* follower.next;
            }
            return {
              listed: yield* client.OpenChangedTurns({ sessionId }).pipe(Stream.runHead),
              turns: soFar(),
            };
          }).pipe(Effect.scoped),
        );

        const started = turns[2];
        assert.isNotNull(started?.harnessStarted ?? null);
        assert.strictEqual(started?.snapshots?.before._tag, "SnapshotTaken");
        assert.strictEqual(started?.snapshots?.after?._tag, "SnapshotTaken");
        assert.deepStrictEqual(listOf(started), [["n.txt", "new", 1, 0]]);
        assert.deepStrictEqual(started?.snapshots?.before, turns[1]?.snapshots?.after);
        assert.deepStrictEqual(listOf(turns[0]), []);
        assert.deepStrictEqual(listOf(turns[1]), [["task.txt", "new", 1, 0]]);
        assert.deepStrictEqual(
          Option.map(listed, listedTurnsOf),
          Option.some([
            [2, "Reply with the single word meanwhile.", 1, 1, 0],
            [3, "command", 1, 1, 0],
          ]),
        );
      }),
  );

  const holdingTheSecondCapture = [
    `case " $* " in *" update-ref "*)`,
    `  if [ -e "$folder/second" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
    `  if [ -e "$folder/first" ]; then : > "$folder/second"; fi`,
    `  : > "$folder/first";;`,
    `esac`,
    `exec "$realGit" "$@"`,
  ].join("\n");

  const holdingTheSecondLook = [
    `case " $* " in *" --points-at="*)`,
    `  if [ -e "$folder/looked" ]; then echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
    `  : > "$folder/looked";;`,
    `esac`,
    `exec "$realGit" "$@"`,
  ].join("\n");

  const whileAWakeTurnWaits = Effect.fnUntraced(function* (
    holdingGit: string,
    meanwhileDoes: (waiting: {
      readonly endClaudeCode: Effect.Effect<unknown>;
      readonly follower: Follower;
      readonly goOn: Effect.Effect<void>;
      readonly soFar: () => ReadonlyArray<Turn>;
    }) => Effect.Effect<void>,
  ) {
    const folder = yield* repository(committed);
    const claudeCodeEnds = yield* Deferred.make<void>();
    const playback = replayRecording(backgroundCommand);
    const ending: AgentSdk = {
      ...playback,
      query: (params) =>
        Effect.map(playback.query(params), (running) => ({
          ...running,
          messages: running.messages.pipe(Stream.interruptWhen(Deferred.await(claudeCodeEnds))),
        })),
    };

    return yield* withGit(holdingGit, (wrapper) =>
      Effect.gen(function* () {
        const gate = yield* gateIn(wrapper);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        const client = yield* connect(yield* hostOn(dataFolder, ending));
        const sessionId = yield* startSession(client, backgroundCommand, folder);
        const follower = yield* follow(client, sessionId);
        const [startsTheCommand = "", meanwhile = ""] = recordedMessages(backgroundCommand);
        const soFar = () => [...turnsIn(follower.updates).values()];
        yield* sendWaitingForSnapshot(client, sessionId, folder, startsTheCommand);
        yield* playUntil(follower, () => (soFar()[0]?.end ?? null) !== null);
        yield* untilRefsAre(client, folder, 2);
        yield* sendUntilHandedOver(client, sessionId, dataFolder, meanwhile);
        yield* playUntil(follower, () => soFar().length >= 3);
        yield* gate.told;
        yield* meanwhileDoes({
          endClaudeCode: Deferred.succeed(claudeCodeEnds, undefined),
          follower,
          goOn: gate.goOn,
          soFar,
        });
        while ((soFar()[1]?.snapshots?.after ?? null) === null) {
          yield* follower.next;
        }
        return { items: follower.updates.flatMap(({ items }) => items), turns: soFar() };
      }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "a Turn Claude Code started by itself that waits for the Turn before's second Snapshot ends with Claude Code's stream, without a Snapshot, and the Turn before keeps its own all the same",
    () =>
      Effect.gen(function* () {
        let whileHeld: ReadonlyArray<Turn> = [];
        const { turns } = yield* whileAWakeTurnWaits(
          holdingTheSecondCapture,
          Effect.fnUntraced(function* ({ endClaudeCode, follower, goOn, soFar }) {
            yield* endClaudeCode;
            while ((soFar()[2]?.end ?? null) === null) {
              yield* follower.next;
            }
            whileHeld = soFar();
            yield* goOn;
          }),
        );

        assert.isNotNull(whileHeld[2]?.harnessStarted ?? null);
        assert.isNull(whileHeld[1]?.snapshots?.after ?? null);
        assert.strictEqual(whileHeld[2]?.end?.reason, "failed");
        assert.isNull(turns[2]?.snapshots ?? null);
        assert.strictEqual(turns[1]?.snapshots?.after?._tag, "SnapshotTaken");
      }),
  );

  it.effect(
    "a Turn Claude Code started by itself ends with Claude Code's stream also while the `git` that looks for the ref of the one after the Turn before does not return, which ends with it, and has no Snapshot",
    () =>
      Effect.gen(function* () {
        let endedAfter = -1;
        const { turns } = yield* whileAWakeTurnWaits(
          holdingTheSecondLook,
          Effect.fnUntraced(function* ({ endClaudeCode, follower, soFar }) {
            const from = yield* Clock.currentTimeMillis;
            yield* endClaudeCode;
            while ((soFar()[2]?.end ?? null) === null) {
              yield* follower.next;
            }
            endedAfter = (yield* Clock.currentTimeMillis) - from;
            assert.isFalse(hostRunsGit());
          }),
        );

        assert.strictEqual(endedAfter, 0);
        assert.isNotNull(turns[2]?.harnessStarted ?? null);
        assert.strictEqual(turns[2]?.end?.reason, "failed");
        assert.isNull(turns[2]?.snapshots ?? null);
        assert.strictEqual(turns[1]?.snapshots?.after?._tag, "SnapshotTaken");
      }),
  );

  it.effect(
    "a Turn Claude Code started by itself loses nothing of what Claude Code reports while it waits for the Turn before's second Snapshot, at which it then begins",
    () =>
      Effect.gen(function* () {
        let whileHeld: ReadonlyArray<Turn> = [];
        const { items, turns } = yield* whileAWakeTurnWaits(
          holdingTheSecondCapture,
          Effect.fnUntraced(function* ({ follower, goOn, soFar }) {
            yield* TestClock.adjust("30 seconds");
            yield* follower.takeWaiting;
            whileHeld = soFar();
            yield* goOn;
            while ((soFar()[2]?.end ?? null) === null) {
              yield* follower.next;
            }
          }),
        );

        const woken = turns[2];
        const answers = new Map(
          items.flatMap(({ closing, content, id, turnId }) =>
            turnId === woken?.id && content._tag === "AnswerText"
              ? [[id, [content.text, closing]]]
              : [],
          ),
        );
        assert.isNull(whileHeld[2]?.end ?? null);
        assert.strictEqual(woken?.end?.reason, "completed");
        assert.strictEqual(woken?.snapshots?.before._tag, "SnapshotTaken");
        assert.deepStrictEqual(woken?.snapshots?.before, turns[1]?.snapshots?.after);
        assert.deepStrictEqual(
          [...answers.values()],
          [
            [
              "The background `sleep 8` finished with exit code 0. Nothing else is pending.",
              "completed",
            ],
          ],
        );
      }),
  );

  it.effect(
    "deleting a Session whose Project, a subfolder of a repository, is gone removes its refs from that repository",
    () =>
      Effect.gen(function* () {
        const top = yield* repository(committed);
        const folder = join(top, "app");
        mkdirSync(folder);
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayFolder("dm-bench-snapshot-data-"),
            replayRecording(plainTextAnswer),
          ),
        );
        yield* snapshottedTurnIn(client, folder);
        const sessionIds = new Set(benchRefs(top).map((line) => line.split("/")[3] ?? ""));
        rmSync(folder, { recursive: true });

        for (const sessionId of sessionIds) {
          yield* client.DeleteSession({ sessionId: SessionId.make(sessionId) });
        }
        yield* untilRefsAre(client, top, 0);

        assert.strictEqual(sessionIds.size, 1);
        assert.deepStrictEqual(benchRefs(top), []);
      }),
  );

  it.effect(
    "a Session deleted while its Turn's second Snapshot is captured keeps none of its refs, and that Snapshot's ref is never written",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const holdingGit = [
          `case " $* " in *" update-ref "*) echo "$*" >> "$folder/refs-written";; esac`,
          `case " $* " in *" commit-tree "*)`,
          `  if [ -e "$folder/first" ] && [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi`,
          `  : > "$folder/first";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { gone, written } = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const client = yield* connect(
              yield* hostOn(
                yield* throwawayFolder("dm-bench-snapshot-data-"),
                replayRecording(plainTextAnswer),
              ),
            );
            const sessionId = yield* startSession(client, plainTextAnswer, folder);
            const follower = yield* follow(client, sessionId);
            const [message = ""] = recordedMessages(plainTextAnswer);
            yield* sendWaitingForSnapshot(client, sessionId, folder, message);
            yield* playUntil(follower, ended);
            yield* gate.told;
            const deleting = yield* Effect.forkChild(client.DeleteSession({ sessionId }));
            while (
              Exit.isSuccess(
                yield* client.OpenSession({ sessionId }).pipe(Stream.runHead, Effect.exit),
              )
            ) {
              yield* TestClock.adjust("100 millis");
            }
            yield* gate.goOn;
            const deleted = yield* Fiber.join(deleting).pipe(Effect.exit);
            yield* untilRefsAre(client, folder, 0);
            return {
              gone: deleted,
              written: readFileSync(join(wrapper, "refs-written"), "utf8"),
            };
          }).pipe(Effect.scoped),
        );

        assert.isTrue(Exit.isSuccess(gone));
        assert.deepStrictEqual(benchRefs(folder), []);
        assert.include(written, "/before ");
        assert.notInclude(written, "/after ");
      }),
  );

  it.effect(
    "a Session deleted while its cut Turn's second Snapshot is captured at the next start keeps none of its refs",
    () =>
      Effect.gen(function* () {
        const { dataFolder, folder, sessionId } = yield* cutTurn;
        const holdingGit = [
          `case " $* " in *" update-ref "*)`,
          `  if [ ! -e "$folder/held" ]; then : > "$folder/held"; echo $$ > "$folder/told"; read go < "$folder/go"; fi;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const gone = yield* withGit(holdingGit, (wrapper) =>
          Effect.gen(function* () {
            const gate = yield* gateIn(wrapper);
            const back = yield* connect(yield* hostOn(dataFolder, replayRecording(stoppedTurn)));
            yield* gate.told;
            const deleting = yield* Effect.forkChild(back.DeleteSession({ sessionId }));
            while (
              Exit.isSuccess(
                yield* back.OpenSession({ sessionId }).pipe(Stream.runHead, Effect.exit),
              )
            ) {
              yield* back.DescribeHost();
            }
            yield* gate.goOn;
            const deleted = yield* Fiber.join(deleting).pipe(Effect.exit);
            yield* untilRefsAre(back, folder, 0);
            return deleted;
          }),
        );

        assert.isTrue(Exit.isSuccess(gone));
        assert.deepStrictEqual(benchRefs(folder), []);
      }),
  );

  it.effect(
    "deleting a Session removes the refs of its Snapshots and leaves every other ref; a removal that fails is logged and tried again up to five times, and the delete is done all the same",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const client = yield* connect(
          yield* hostOn(
            yield* throwawayFolder("dm-bench-snapshot-data-"),
            replayRecording(plainTextAnswer),
          ),
        );
        const [message = ""] = recordedMessages(plainTextAnswer);
        const sessionWithATurn = Effect.gen(function* () {
          const sessionId = yield* startSession(client, plainTextAnswer, folder);
          const follower = yield* follow(client, sessionId);
          yield* sendWaitingForSnapshot(client, sessionId, folder, message);
          yield* playUntil(follower, ended);
          yield* untilAfterSnapshot(follower);
          return sessionId;
        });
        const deleted = yield* sessionWithATurn;
        const kept = yield* sessionWithATurn;
        const failing = yield* sessionWithATurn;
        gitIn(folder, "update-ref", "refs/heads/keep", "HEAD");
        gitIn(
          folder,
          "update-ref",
          `refs/dm-bench/snapshots/${deleted}-beside/a-turn/before`,
          "HEAD",
        );
        const refsOf = (sessionId: SessionId) =>
          benchRefs(folder).filter((line) =>
            line.startsWith(`refs/dm-bench/snapshots/${sessionId}/`),
          );
        const others = gitIn(folder, "for-each-ref", "--format=%(refname)")
          .split("\n")
          .filter(
            (ref) => ref.length > 0 && !ref.startsWith(`refs/dm-bench/snapshots/${deleted}/`),
          );
        const lockedFolder = join(folder, ".git", "refs", "dm-bench", "snapshots", failing);

        yield* client.DeleteSession({ sessionId: deleted });
        while (refsOf(deleted).length > 0) {
          yield* client.DescribeHost();
        }
        const afterTheDelete = gitIn(folder, "for-each-ref", "--format=%(refname)");
        const lockedFolders = readdirSync(lockedFolder).map((turn) => join(lockedFolder, turn));
        const lockAll = (mode: number) => {
          for (const locked of lockedFolders) {
            chmodSync(locked, mode);
          }
        };
        lockAll(0o500);
        const stayedBefore = refsStayed();
        const untilStayed = Effect.fnUntraced(function* (times: number) {
          while (refsStayed() - stayedBefore < times) {
            yield* client.DescribeHost();
          }
        });
        const failed = yield* Effect.ensuring(
          Effect.gen(function* () {
            const answered = yield* client.DeleteSession({ sessionId: failing }).pipe(Effect.exit);
            for (const [tried, wait] of [100, 200, 400, 800].entries()) {
              yield* untilStayed(tried + 1);
              yield* TestClock.adjust(wait);
            }
            yield* untilStayed(5);
            yield* TestClock.adjust("1 minute");
            yield* client.DescribeHost();
            return answered;
          }),
          Effect.sync(() => lockAll(0o755)),
        );
        const gone = yield* client
          .OpenSession({ sessionId: failing })
          .pipe(Stream.runHead, Effect.flip);

        assert.deepStrictEqual(refsOf(deleted), []);
        assert.deepStrictEqual(
          afterTheDelete.split("\n").filter((ref) => ref.length > 0),
          others,
        );
        assert.strictEqual(refsOf(kept).length, 2);
        assert.isTrue(Exit.isSuccess(failed));
        assert.strictEqual(gone._tag, "SessionNotFound");
        assert.strictEqual(refsOf(failing).length, 2);
        assert.strictEqual(refsStayed() - stayedBefore, 5);
      }).pipe(Effect.provide(Logger.layer([keepLogged], { mergeWithExisting: true }))),
  );
});

describe("the `git` a capture runs", () => {
  it.effect("keeps the first 64 KB of what a failing `git` prints as errors", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const noisyGit = [
        `case " $* " in *" add "*) head -c 1048576 /dev/zero | tr '\\0' e >&2; exit 1;; esac`,
        `exec "$realGit" "$@"`,
      ].join("\n");

      const { turn } = yield* withGit(noisyGit, () => turnIn(folder, () => {}, { listed: false }));

      assert.deepStrictEqual(turn?.snapshots?.before, new NoSnapshot({ reason: "failed" }));
      const failures = loggedWhole
        .flat()
        .flatMap((part) =>
          typeof part === "object" &&
          part !== null &&
          "_tag" in part &&
          part._tag === "GitFailed" &&
          "args" in part &&
          Array.isArray(part.args) &&
          part.args.includes("add") &&
          "stderr" in part
            ? [part.stderr]
            : [],
        );
      assert.isAbove(failures.length, 0);
      for (const stderr of failures) {
        assert.strictEqual(stderr, "e".repeat(64 * 1024));
      }
    }).pipe(Effect.provide(Logger.layer([keepLogged], { mergeWithExisting: true }))),
  );

  it.effect(
    "ends a `git` it was waiting for when the Host stops, also while a process it started holds its output open",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        const { sessionId, turn } = yield* Effect.scoped(
          turnIn(folder, () => writeFileSync(join(folder, "n.txt"), "new\n"), { dataFolder }),
        );
        const escapingGit = [
          `case " $* " in *" -p "*)`,
          `  perl -e 'use POSIX; setsid(); open(my $f, ">", $ARGV[0]); print $f "$$\\n"; close($f); exec "sleep", "600"' "$folder/told" &`,
          `  exec sleep 600;;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const escaped = yield* withGit(escapingGit, (wrapper) =>
          Effect.gen(function* () {
            execFileSync("mkfifo", [join(wrapper, "told")], { timeout: fixtureCommandMillis });
            const run = yield* Scope.make();
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(plainTextAnswer)).pipe(Scope.provide(run)),
            );
            yield* client
              .ChangesOfTurn({ sessionId, turnId: turn!.id })
              .pipe(Effect.ignore, Effect.forkScoped);
            const pid = Number(
              (yield* Effect.promise(() => readFile(join(wrapper, "told"), "utf8"))).trim(),
            );
            yield* Scope.close(run, Exit.void);
            return pid;
          }),
        );

        assert.isAbove(escaped, 0);
        process.kill(escaped, "SIGKILL");
      }),
  );
});

describe("the Session's Turns that changed files", () => {
  it.effect(
    "gives at subscribe every Turn that changed files with its number, how its message begins and its totals, and the whole list again after a Turn that changed files",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const dataFolder = yield* throwawayFolder("dm-bench-snapshot-data-");
        const client = yield* connect(yield* hostOn(dataFolder, replayRecording(plainTextAnswer)));
        const sessionId = yield* startSession(client, plainTextAnswer, folder);
        const follower = yield* follow(client, sessionId);
        const begins = "Answer in Markdown and use no tools: a heading…";
        yield* nextTurnChanging(client, follower, sessionId, dataFolder, () =>
          writeFileSync(join(folder, "n.txt"), "new\nlines\n"),
        );
        yield* nextTurnChanging(client, follower, sessionId, dataFolder, () => {});

        const received = yield* followChangedTurns(client, sessionId);
        const atSubscribe = yield* Queue.take(received);
        yield* nextTurnChanging(client, follower, sessionId, dataFolder, () => {
          writeFileSync(join(folder, "a.txt"), "one\n2\nthree\n");
          rmSync(join(folder, "c.txt"));
        });
        const after = yield* Queue.take(received);
        const more = yield* Queue.clear(received);

        assert.isFalse(atSubscribe.notARepository);
        assert.deepStrictEqual(listedTurnsOf(atSubscribe), [[1, begins, 1, 2, 0]]);
        assert.deepStrictEqual(more, []);
        assert.isFalse(after.notARepository);
        assert.deepStrictEqual(listedTurnsOf(after), [
          [1, begins, 1, 2, 0],
          [3, begins, 2, 1, 3],
        ]);
        assert.deepStrictEqual(
          after.turns.map((turn) => turn.id),
          [...turnsIn(follower.updates).values()].flatMap((turn, at) =>
            at === 1 ? [] : [turn.id],
          ),
        );
      }),
  );

  it.effect(
    "says so when the Session's newest Turn lacked a Snapshot because the folder is no Git repository, and lists no Turn",
    () =>
      Effect.gen(function* () {
        const plain = yield* throwawayFolder("dm-bench-snapshot-plain-");
        const { client, sessionId } = yield* turnIn(
          plain,
          () => writeFileSync(join(plain, "n.txt"), "new\n"),
          { listed: false },
        );

        const listed = yield* client.OpenChangedTurns({ sessionId }).pipe(Stream.runHead);

        assert.deepStrictEqual(
          Option.map(listed, (list) => [list.notARepository, listedTurnsOf(list)]),
          Option.some([true, []]),
        );
      }),
  );

  it.effect(
    "ends with not found when the Session is deleted, and refuses a Session it does not have",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        const { client, sessionId } = yield* turnIn(folder, () =>
          writeFileSync(join(folder, "n.txt"), "new\n"),
        );
        const received = yield* Queue.unbounded<string>();
        yield* client.OpenChangedTurns({ sessionId }).pipe(
          Stream.runForEach((listed) => Queue.offer(received, `${listed.turns.length} listed`)),
          Effect.catch((error) => Queue.offer(received, error._tag)),
          Effect.forkScoped,
        );
        const first = yield* Queue.take(received);

        yield* client.DeleteSession({ sessionId });
        const last = yield* Queue.take(received);
        const unknown = yield* client
          .OpenChangedTurns({ sessionId: SessionId.make(randomUUID()) })
          .pipe(Stream.runHead, Effect.flip);

        assert.deepStrictEqual(
          [first, last, unknown._tag],
          ["1 listed", "SessionNotFound", "SessionNotFound"],
        );
      }),
  );
});
