import { NoSnapshot } from "@dm-bench/core/shapes";
import type { Turn } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Logger, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  benchRefs,
  commitOf,
  committed,
  listOf,
  repository,
  turnIn,
} from "./test-support/snapshot-turns.ts";
import { gitIn, write } from "./test-support/throwaway-folders.ts";

const nest = (folder: string, name: string) => {
  gitIn(folder, "init", "--quiet", "--initial-branch=main", name);
  write(folder, { [`${name}/inside.txt`]: "inside\n" });
};

const heldBy = (folder: string, snapshot: Parameters<typeof commitOf>[0]) =>
  gitIn(folder, "ls-tree", "-r", "-z", "--name-only", commitOf(snapshot))
    .split("\0")
    .filter((path) => path !== "");

const bothHeldBy = (folder: string, turn: Turn | undefined) => [
  heldBy(folder, turn?.snapshots?.before),
  heldBy(folder, turn?.snapshots?.after ?? undefined),
];

const contentIn = (folder: string, snapshot: Parameters<typeof commitOf>[0], path: string) =>
  gitIn(folder, "show", `${commitOf(snapshot)}:${path}`);

const keepingWarnings = <A, E, R>(use: (warned: ReadonlyArray<string>) => Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const warned: Array<string> = [];
    const keep = Logger.make(({ logLevel, message }) => {
      if (logLevel !== "Debug" && logLevel !== "Trace" && logLevel !== "Info") {
        const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
        warned.push(parts.map((part) => JSON.stringify(part)).join(" "));
      }
    });
    const patientClock = TestClock.layer({ warningDelay: "1 hour" });
    return Effect.scoped(use(warned)).pipe(
      Effect.provide(Layer.merge(Logger.layer([keep]), patientClock)),
    );
  });

describe("the Snapshots beside a nested repository", () => {
  it.effect("leave out each that has no commit, and hold one that has one by its commit", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      nest(folder, "fresh");
      nest(folder, "deep/with [odd] name*");
      nest(folder, "begun");
      gitIn(join(folder, "begun"), "commit", "--quiet", "--allow-empty", "--message", "Begun");
      write(folder, { "deep/with o name/plain.txt": "plain\n" });
      const index = readFileSync(join(folder, ".git", "index"));

      const { turn } = yield* turnIn(folder, () => {
        nest(folder, "during the Turn");
        write(folder, { "a.txt": "one\n", "fresh/inside.txt": "changed\n", "n.txt": "new\n" });
      });

      const before = [...Object.keys(committed), "begun", "deep/with o name/plain.txt"];
      assert.deepStrictEqual(listOf(turn), [
        ["a.txt", "changed", 0, 2],
        ["n.txt", "new", 1, 0],
      ]);
      assert.deepStrictEqual(bothHeldBy(folder, turn), [
        before.toSorted(),
        [...before, "n.txt"].toSorted(),
      ]);
      assert.deepStrictEqual(readFileSync(join(folder, ".git", "index")), index);
    }),
  );

  it.effect("are taken beside 64 of them, and beside 65 the first failure stands", () =>
    keepingWarnings((warned) =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        for (let count = 1; count <= 64; count += 1) {
          nest(folder, `nested-${count}`);
        }

        const atTheLimit = yield* turnIn(folder, () => write(folder, { "n.txt": "new\n" }));
        const warnedAtTheLimit = [...warned];
        nest(folder, "one-more");
        const pastIt = yield* turnIn(folder, () => {}, { listed: false });

        assert.deepStrictEqual(listOf(atTheLimit.turn), [["n.txt", "new", 1, 0]]);
        assert.deepStrictEqual(warnedAtTheLimit, []);
        assert.deepStrictEqual(
          pastIt.turn?.snapshots?.before,
          new NoSnapshot({ reason: "failed" }),
        );
        assert.include(warned[0], "does not have a commit checked out");
      }),
    ),
  );
});

describe("the Snapshots of a folder with files Git cannot read", () => {
  it.effect.skipIf(process.getuid?.() === 0)(
    "hold a tracked one as the repository's index has it, and leave a new one out",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository({ ...committed, "locked.txt": "committed\n" });
        write(folder, { "locked.txt": "edited\n", "secret.txt": "secret\n" });
        for (const path of ["locked.txt", "secret.txt"]) {
          chmodSync(join(folder, path), 0o000);
        }

        const { turn } = yield* turnIn(folder, () => write(folder, { "n.txt": "new\n" }));

        const after = turn?.snapshots?.after ?? undefined;
        assert.deepStrictEqual(listOf(turn), [["n.txt", "new", 1, 0]]);
        assert.strictEqual(contentIn(folder, after, "locked.txt"), "committed\n");
        assert.notInclude(heldBy(folder, after), "secret.txt");
      }),
  );
});

const ignoringRepository = Effect.gen(function* () {
  const top = yield* repository({ ".gitignore": "/ignored/\n", "a.txt": "one\n" });
  write(top, { "ignored/project/secret.txt": "secret\n" });
  return { top, folder: join(top, "ignored", "project") };
});

const trackedIn = (top: string, files: Readonly<Record<string, string>>) => {
  write(top, files);
  gitIn(top, "add", "--force", "--", ...Object.keys(files));
  gitIn(top, "commit", "--quiet", "--message", "Track them all the same");
};

describe("the Snapshots of a folder its own repository ignores", () => {
  it.effect("hold its tracked files only", () =>
    Effect.gen(function* () {
      const { folder, top } = yield* ignoringRepository;
      trackedIn(top, { "ignored/project/gone.txt": "gone\n", "ignored/project/kept.txt": "one\n" });

      const { turn } = yield* turnIn(folder, () => {
        write(folder, { "kept.txt": "one\ntwo\n", "n.txt": "new\n" });
        gitIn(folder, "rm", "--quiet", "gone.txt");
      });

      assert.deepStrictEqual(listOf(turn), [
        ["gone.txt", "deleted", 0, 1],
        ["kept.txt", "changed", 1, 0],
      ]);
      assert.deepStrictEqual(bothHeldBy(top, turn), [["gone.txt", "kept.txt"], ["kept.txt"]]);
    }),
  );

  it.effect(
    "are none where nothing in it is tracked, for a reason of its own that counts as no repository, and the log holds no failure",
    () =>
      keepingWarnings((warned) =>
        Effect.gen(function* () {
          const { folder, top } = yield* ignoringRepository;

          const { client, sessionId, turn } = yield* turnIn(
            folder,
            () => write(folder, { "n.txt": "new\n" }),
            { listed: false },
          );
          const listed = yield* client.OpenChangedTurns({ sessionId }).pipe(Stream.runHead);

          assert.strictEqual(turn?.end?.reason, "completed");
          assert.deepStrictEqual(
            turn?.snapshots?.before,
            new NoSnapshot({ reason: "nothingTracked" }),
          );
          assert.isNull(turn?.snapshots?.after);
          assert.isNull(turn?.changes);
          assert.strictEqual(Option.getOrUndefined(listed)?.notARepository, true);
          assert.deepStrictEqual(benchRefs(top), []);
          assert.deepStrictEqual(warned, []);
        }),
      ),
  );

  it.effect("end with a Turn after which nothing in it is tracked any more", () =>
    keepingWarnings((warned) =>
      Effect.gen(function* () {
        const { folder, top } = yield* ignoringRepository;
        trackedIn(top, { "ignored/project/kept.txt": "one\n" });

        const { client, sessionId, turn } = yield* turnIn(folder, () =>
          gitIn(folder, "rm", "--quiet", "--cached", "kept.txt"),
        );
        const listed = yield* client.OpenChangedTurns({ sessionId }).pipe(Stream.runHead);

        assert.deepStrictEqual(heldBy(top, turn?.snapshots?.before), ["kept.txt"]);
        assert.deepStrictEqual(
          turn?.snapshots?.after,
          new NoSnapshot({ reason: "nothingTracked" }),
        );
        assert.isNull(turn?.changes);
        assert.strictEqual(Option.getOrUndefined(listed)?.notARepository, true);
        assert.deepStrictEqual(warned, []);
      }),
    ),
  );

  it.effect("are whole in a subfolder where an empty line of the `.gitignore` ends in CRLF", () =>
    Effect.gen(function* () {
      const top = yield* repository({ ".gitignore": "x.txt\r\n\r\ny.txt\r\n", "a.txt": "one\n" });
      write(top, { "project/b.txt": "bee\n" });

      const { turn } = yield* turnIn(join(top, "project"), () =>
        write(top, { "project/n.txt": "new\n" }),
      );

      assert.deepStrictEqual(listOf(turn), [["n.txt", "new", 1, 0]]);
      assert.deepStrictEqual(bothHeldBy(top, turn), [["b.txt"], ["b.txt", "n.txt"]]);
    }),
  );
});
