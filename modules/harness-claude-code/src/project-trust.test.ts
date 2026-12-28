/**
 * Project Trust at the Host's connection: a recorded Claude Code, a throwaway folder for
 * `CLAUDE_CONFIG_DIR` and the home folder, and the real `git` on throwaway repositories. Time
 * passes on the test clock only, apart from the connection's pings and the `git` it runs.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { HostModule, RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Logger, Option, Redacted, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, recordedSettings, replayRecording } from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const recording = "plain-text-answer";

const throwawayFolder = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  }).pipe(Effect.provide(NodeFileSystem.layer));

// The test's own `git` names no repository of the program that runs the tests, and reads
// neither the user's nor the system's settings.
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
  execFileSync("git", args, { cwd: folder, env: testsGitEnvironment, encoding: "utf8" });

const makeRepository = (folder: string) => {
  gitIn(folder, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "README.md"), "A repository.\n");
  gitIn(folder, "add", "--all");
  gitIn(folder, "commit", "--quiet", "--message", "The first commit");
  return folder;
};

const otherFolders = {
  "/somewhere/else": { allowedTools: ["Bash(ls)"], hasTrustDialogAccepted: false },
};
const config = {
  oauthAccount: { emailAddress: "someone@example.com", accountUuid: "an-account" },
  mcpServers: { tools: { type: "stdio", command: "/usr/bin/true", args: [], env: {} } },
  userID: "a-user",
  projects: otherFolders,
};
const configText = JSON.stringify(config, null, 2);

/** A throwaway home folder, and a throwaway `CLAUDE_CONFIG_DIR` holding `text` as its file. */
const claudeCodeFolders = (text: string | null = configText) =>
  Effect.gen(function* () {
    const home = yield* throwawayFolder("dm-bench-trust-home-");
    const configDir = yield* throwawayFolder("dm-bench-trust-config-");
    const file = join(configDir, ".claude.json");
    if (text !== null) {
      writeFileSync(file, text, { mode: 0o600 });
      chmodSync(file, 0o600);
    }
    return { home, configDir, file };
  });

type Folders = Effect.Success<ReturnType<typeof claudeCodeFolders>>;

const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

const isObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The file's object, or an empty one when it holds none. */
const configIn = (file: string): Schema.JsonObject =>
  Option.getOrElse(decodeConfig(readFileSync(file, "utf8")), () => ({}));

const trustedKeys = (file: string): ReadonlyArray<string> => {
  const projects = configIn(file)["projects"];
  return Object.entries(isObject(projects) ? projects : {})
    .filter(([, entry]) => isObject(entry) && entry["hasTrustDialogAccepted"] === true)
    .map(([key]) => key)
    .toSorted();
};

const recordedIn = (file: string, key: string) =>
  existsSync(file) && trustedKeys(file).includes(key);

/** What is left in the config folder apart from Claude Code's file: no lock, no temporary file. */
const leftBeside = (folders: Folders) =>
  readdirSync(folders.configDir).filter((name) => name !== ".claude.json");

const logged: Array<string> = [];
const keepLogged = Logger.make(({ message }) => {
  const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
  logged.push(parts.map((part) => JSON.stringify(part)).join(" "));
});
const keepingTheLog = Logger.layer([keepLogged], { mergeWithExisting: true });
const trustLogged = () => logged.filter((line) => line.includes("Project Trust"));

interface Watched {
  readonly sdk: AgentSdk;
  /** Done as the first query begins, with whether the file held the key named then. */
  readonly queried: Deferred.Deferred<boolean>;
  readonly askedWithout: Deferred.Deferred<boolean>;
  readonly settingSources: Array<ReadonlyArray<string> | null>;
}

/** The recording's Agent SDK, which notes as each query begins whether `key` is recorded. */
const watchedSdk = (file: string, key: string) =>
  Effect.gen(function* () {
    const played = replayRecording(recording);
    const queried = yield* Deferred.make<boolean>();
    const askedWithout = yield* Deferred.make<boolean>();
    const settingSources: Array<ReadonlyArray<string> | null> = [];
    const sdk: AgentSdk = {
      ...played,
      query: (params) =>
        Effect.andThen(
          Effect.sync(() => {
            settingSources.push(params.options.settingSources ?? null);
            Deferred.doneUnsafe(queried, Effect.succeed(recordedIn(file, key)));
          }),
          played.query(params),
        ),
      startUp: (workingFolder) =>
        Effect.andThen(
          Deferred.succeed(askedWithout, recordedIn(file, key)),
          played.startUp(workingFolder),
        ),
    };
    return { sdk, queried, askedWithout, settingSources } satisfies Watched;
  });

const hostWith = (folders: Folders, sdk: AgentSdk, change?: (module: HostModule) => HostModule) =>
  Effect.gen(function* () {
    const dataFolder = yield* throwawayFolder("dm-bench-trust-data-");
    const module = claudeCodeAdapter({
      sdk,
      folders: { home: () => folders.home, configDir: () => folders.configDir },
    });
    const host: RunningHost = yield* startHost({
      dataFolder,
      port: 0,
      access,
      modules: [change === undefined ? module : change(module)],
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  });

const sendIn = (client: HostClient, folder: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(recording);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    yield* client.SendMessage({
      sessionId: id,
      itemId: SessionItemId.make(randomUUID()),
      text: recordedMessages(recording)[0] ?? "",
    });
    return id;
  });

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenSession({ sessionId }).pipe(Stream.runHead), Option.getOrThrow);

const endOf = (update: SessionUpdate) => update.turns[0]?.end ?? null;

const sleepDueWithin = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at <= timestamp + millis);
    }),
  );

const sleepDueAt = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at === timestamp + millis);
    }),
  );

/**
 * Moves the clock on only while something sleeps for at most the lock's retry, as the wait for
 * a lock taken does, until the first query begins; `atLockWait` runs before the first move.
 */
const untilQueried = Effect.fnUntraced(function* (
  client: HostClient,
  watched: Watched,
  atLockWait: () => void = () => {},
) {
  let moves = 0;
  for (let asked = 0; !(yield* Deferred.isDone(watched.queried)); asked += 1) {
    if (asked > 100_000) {
      return yield* Effect.die(new Error("The query did not begin."));
    }
    if (yield* sleepDueWithin(100)) {
      if (moves === 0) {
        atLockWait();
      }
      moves += 1;
      yield* TestClock.adjust("100 millis");
    } else {
      yield* client.DescribeHost();
    }
  }
  return { recorded: yield* Deferred.await(watched.queried), moves };
});

/** Plays the Turn to its end on the test clock, and gives its end. */
const playedToTheEnd = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let step = 0; step < 600; step += 1) {
    const end = endOf(yield* wholeOf(client, sessionId));
    if (end !== null) {
      return end;
    }
    yield* TestClock.adjust("100 millis");
  }
  return yield* Effect.die(new Error("The Turn did not end."));
});

/** Sends a Turn in `folder` and plays it to its end; the keys recorded, the end and what was seen. */
const turnIn = Effect.fnUntraced(function* (folders: Folders, folder: string, key = folder) {
  const watched = yield* watchedSdk(folders.file, key);
  const client = yield* hostWith(folders, watched.sdk);
  const sessionId = yield* sendIn(client, folder);
  const { recorded } = yield* untilQueried(client, watched);
  const end = yield* playedToTheEnd(client, sessionId);
  return { recorded, end, watched };
});

const real = (path: string) => realpathSync(path);

describe("Project Trust for Claude Code", () => {
  it.effect(
    "records the folder before the query of a Turn begins, and names the setting sources user, project and local",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const project = yield* throwawayFolder("dm-bench-trust-project-");

        const { end, recorded, watched } = yield* turnIn(folders, project);

        assert.isTrue(recorded);
        assert.strictEqual(end.reason, "completed");
        assert.deepStrictEqual(watched.settingSources, [["user", "project", "local"]]);
      }),
  );

  it.effect("records the folder before Claude Code is asked what it offers there", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* watchedSdk(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk);
      const { id: projectId } = yield* client.ProjectForFolder({ folder: project });
      const { id: sessionId } = yield* client.StartSession({ projectId });

      yield* client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead);

      assert.isTrue(yield* Deferred.await(watched.askedWithout));
    }),
  );

  it.effect(
    "records a plain folder as named and with its links resolved, and nothing else in the file changes",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const link = join(yield* throwawayFolder("dm-bench-trust-links-"), "project");
        symlinkSync(project, link);

        yield* turnIn(folders, link);

        assert.deepStrictEqual(trustedKeys(folders.file), [link, real(project)].toSorted());
        assert.deepStrictEqual(configIn(folders.file), {
          ...config,
          projects: {
            ...otherFolders,
            [link]: { hasTrustDialogAccepted: true },
            [real(project)]: { hasTrustDialogAccepted: true },
          },
        });
        assert.strictEqual(statSync(folders.file).mode & 0o777, 0o600);
        assert.deepStrictEqual(leftBeside(folders), []);
      }),
  );

  it.effect(
    "records a repository's root, a subfolder of it with the root, and a Git worktree with the main checkout's root",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const repository = makeRepository(yield* throwawayFolder("dm-bench-trust-repository-"));
        const subfolder = join(repository, "sub");
        mkdirSync(subfolder);
        const worktree = join(yield* throwawayFolder("dm-bench-trust-worktrees-"), "worktree");
        gitIn(repository, "worktree", "add", "--quiet", "-b", "other", worktree);

        yield* turnIn(folders, repository);
        const atRoot = trustedKeys(folders.file);
        yield* turnIn(folders, subfolder);
        const withSubfolder = trustedKeys(folders.file);
        yield* turnIn(folders, worktree);
        const withWorktree = trustedKeys(folders.file);

        assert.deepStrictEqual(atRoot, [...new Set([repository, real(repository)])].toSorted());
        assert.deepStrictEqual(
          withSubfolder,
          [...new Set([...atRoot, subfolder, real(subfolder)])].toSorted(),
        );
        assert.deepStrictEqual(
          withWorktree,
          [...new Set([...withSubfolder, worktree, real(worktree)])].toSorted(),
        );
        assert.deepStrictEqual(leftBeside(folders), []);
      }),
  );

  it.effect(
    "records a folder inside a repository whose root is the home folder, without the root",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        makeRepository(folders.home);
        const project = join(folders.home, "project");
        mkdirSync(project);

        yield* turnIn(folders, project);

        assert.deepStrictEqual(
          trustedKeys(folders.file),
          [...new Set([project, real(project)])].toSorted(),
        );
      }),
  );

  it.effect(
    "records a folder with a forged pointer to another repository, without that repository's root",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const other = makeRepository(yield* throwawayFolder("dm-bench-trust-other-"));
        const realWorktree = join(yield* throwawayFolder("dm-bench-trust-worktrees-"), "real-wt");
        gitIn(other, "worktree", "add", "--quiet", "-b", "real", realWorktree);
        const forged = yield* throwawayFolder("dm-bench-trust-forged-");
        const forgedToWorktree = yield* throwawayFolder("dm-bench-trust-forged-");
        writeFileSync(join(forged, ".git"), `gitdir: ${join(other, ".git")}\n`);
        writeFileSync(
          join(forgedToWorktree, ".git"),
          `gitdir: ${join(other, ".git", "worktrees", "real-wt")}\n`,
        );

        yield* turnIn(folders, forged);
        yield* turnIn(folders, forgedToWorktree);

        assert.notInclude(trustedKeys(folders.file), real(other));
        assert.deepStrictEqual(
          trustedKeys(folders.file),
          [...new Set([forged, real(forged), forgedToWorktree, real(forgedToWorktree)])].toSorted(),
        );
      }),
  );

  it.effect(
    "writes nothing for the home folder, a folder above it, the root of the disk and a folder that does not exist, and the Turns run",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const above = yield* throwawayFolder("dm-bench-trust-above-");
        const home = join(above, "home");
        mkdirSync(home);
        makeRepository(home);
        const inHome = { ...folders, home };
        const missing = join(above, "gone");

        const ends = [
          yield* turnIn(inHome, home),
          yield* turnIn(inHome, above),
          yield* turnIn(inHome, "/"),
          yield* turnIn(inHome, missing),
        ].map(({ end }) => end.reason);

        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
        assert.deepStrictEqual(ends, ["completed", "completed", "completed", "completed"]);
      }),
  );

  it.effect("keeps a file that is a link a link, and writes its target", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders(null);
      const elsewhere = join(yield* throwawayFolder("dm-bench-trust-target-"), "claude.json");
      writeFileSync(elsewhere, configText, { mode: 0o600 });
      symlinkSync(elsewhere, folders.file);
      const project = yield* throwawayFolder("dm-bench-trust-project-");

      yield* turnIn(folders, project);

      assert.isTrue(lstatSync(folders.file).isSymbolicLink());
      assert.strictEqual(realpathSync(folders.file), realpathSync(elsewhere));
      assert.include(trustedKeys(elsewhere), real(project));
      assert.strictEqual(statSync(elsewhere).mode & 0o777, 0o600);
      assert.deepStrictEqual(readdirSync(join(elsewhere, "..")), ["claude.json"]);
    }),
  );

  it.effect(
    "leaves a file that has the folder recorded byte for byte as it was, and takes no lock",
    () =>
      Effect.gen(function* () {
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const recorded = JSON.stringify({
          projects: {
            [project]: { hasTrustDialogAccepted: true, allowedTools: [] },
            [real(project)]: { hasTrustDialogAccepted: true },
          },
        });
        const folders = yield* claudeCodeFolders(recorded);
        const changedAt = statSync(folders.file).mtimeMs;
        // Held by another program: a write would wait for it and give up.
        mkdirSync(`${folders.file}.lock`);
        logged.length = 0;

        const { end } = yield* turnIn(folders, project);

        assert.strictEqual(readFileSync(folders.file, "utf8"), recorded);
        assert.strictEqual(statSync(folders.file).mtimeMs, changedAt);
        assert.deepStrictEqual(trustLogged(), []);
        assert.strictEqual(end.reason, "completed");
        rmdirSync(`${folders.file}.lock`);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "writes nothing into a file that is missing, is not JSON or holds no object under projects, and the Turns run",
    () =>
      Effect.gen(function* () {
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const missing = yield* claudeCodeFolders(null);
        const notJson = yield* claudeCodeFolders("{ this is not JSON");
        const listOfProjects = JSON.stringify({ projects: [project] });
        const projectsNoObject = yield* claudeCodeFolders(listOfProjects);
        logged.length = 0;

        const ends = [
          yield* turnIn(notJson, project),
          yield* turnIn(missing, project),
          yield* turnIn(projectsNoObject, project),
        ].map(({ end }) => end.reason);

        assert.isFalse(existsSync(missing.file));
        assert.strictEqual(readFileSync(notJson.file, "utf8"), "{ this is not JSON");
        assert.strictEqual(readFileSync(projectsNoObject.file, "utf8"), listOfProjects);
        assert.deepStrictEqual(ends, ["completed", "completed", "completed"]);
        assert.lengthOf(trustLogged(), 3);
        for (const folders of [missing, notJson, projectsNoObject]) {
          assert.deepStrictEqual(leftBeside(folders), []);
        }
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "writes nothing while another program holds the lock, says so in the log, and the Turn runs",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const lock = `${folders.file}.lock`;
        mkdirSync(lock);
        logged.length = 0;
        const watched = yield* watchedSdk(folders.file, project);
        const client = yield* hostWith(folders, watched.sdk);
        const sessionId = yield* sendIn(client, project);

        const { moves, recorded } = yield* untilQueried(client, watched);
        const end = yield* playedToTheEnd(client, sessionId);

        assert.isFalse(recorded);
        assert.isAbove(moves, 0);
        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
        assert.isTrue(trustLogged().some((line) => line.includes("Another program holds")));
        assert.strictEqual(end.reason, "completed");
        assert.deepStrictEqual(leftBeside(folders), [".claude.json.lock"]);
        rmdirSync(lock);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect("writes once another program lets go of the lock in time, and leaves no lock", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const lock = `${folders.file}.lock`;
      mkdirSync(lock);
      const watched = yield* watchedSdk(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk);
      yield* sendIn(client, project);

      const { moves, recorded } = yield* untilQueried(client, watched, () => rmdirSync(lock));

      assert.isTrue(recorded);
      assert.isAbove(moves, 0);
      assert.deepStrictEqual(leftBeside(folders), []);
    }),
  );

  it.effect("leaves both entries after two Turns start at once in two folders", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const first = yield* throwawayFolder("dm-bench-trust-project-");
      const second = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* watchedSdk(folders.file, first);
      const client = yield* hostWith(folders, watched.sdk);

      const sessions = yield* Effect.all([sendIn(client, first), sendIn(client, second)], {
        concurrency: "unbounded",
      });
      const both = () =>
        [real(first), real(second)].every((key) => trustedKeys(folders.file).includes(key));
      for (let asked = 0; !both() && asked < 100_000; asked += 1) {
        yield* client.DescribeHost();
      }
      const ends = yield* Effect.forEach(sessions, (sessionId) =>
        playedToTheEnd(client, sessionId),
      );

      assert.includeMembers([...trustedKeys(folders.file)], [real(first), real(second)]);
      assert.deepStrictEqual(
        ends.map(({ reason }) => reason),
        ["completed", "completed"],
      );
      assert.deepStrictEqual(leftBeside(folders), []);
    }),
  );

  it.effect("holds a Turn for 1.5 seconds and no longer when the operation does not return", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* watchedSdk(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk, (module) =>
        module.harnessAdapter === undefined
          ? module
          : {
              ...module,
              harnessAdapter: { ...module.harnessAdapter, recordTrust: () => Effect.never },
            },
      );
      const sessionId = yield* sendIn(client, project);
      for (let asked = 0; !(yield* sleepDueAt(1500)); asked += 1) {
        if (asked > 100_000) {
          return yield* Effect.die(new Error("The wait for the operation did not begin."));
        }
        yield* client.DescribeHost();
      }

      yield* TestClock.adjust("1499 millis");
      for (let asked = 0; asked < 50; asked += 1) {
        yield* client.DescribeHost();
      }
      const heldAt1499 = !(yield* Deferred.isDone(watched.queried));
      yield* TestClock.adjust("1 millis");
      yield* Deferred.await(watched.queried);
      const end = yield* playedToTheEnd(client, sessionId);

      assert.isTrue(heldAt1499);
      assert.strictEqual(end.reason, "completed");
    }),
  );

  it.effect("calls a Harness Adapter without the operation for nothing, and the Turn runs", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* watchedSdk(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk, (module) => {
        if (module.harnessAdapter === undefined) {
          return module;
        }
        const { recordTrust: _recorded, ...adapter } = module.harnessAdapter;
        return { ...module, harnessAdapter: adapter };
      });
      const sessionId = yield* sendIn(client, project);

      yield* Deferred.await(watched.queried);
      const end = yield* playedToTheEnd(client, sessionId);

      assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
      assert.strictEqual(end.reason, "completed");
    }),
  );

  it("runs every test with a CLAUDE_CONFIG_DIR that names no folder of the user's", () => {
    const configDir = process.env["CLAUDE_CONFIG_DIR"] ?? "";

    assert.include(configDir, "dm-bench-tests-");
    assert.isFalse(existsSync(configDir));
  });
});
