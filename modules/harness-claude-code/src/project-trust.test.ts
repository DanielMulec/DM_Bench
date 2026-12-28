/** Time passes on the test clock only, apart from the connection's pings and `git`. */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { databaseFileName, startHost } from "@dm-bench/core/host";
import type { HarnessAdapter, HostModule, RunningHost } from "@dm-bench/core/host";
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
import { DatabaseSync } from "node:sqlite";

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
  readonly trustedAtFirstQuery: Deferred.Deferred<boolean>;
  readonly trustedAtStartUp: Deferred.Deferred<boolean>;
  readonly settingSources: Array<ReadonlyArray<string> | null>;
}

const sdkThatObservesTrust = (file: string, key: string) =>
  Effect.gen(function* () {
    const played = replayRecording(recording);
    const trustedAtFirstQuery = yield* Deferred.make<boolean>();
    const trustedAtStartUp = yield* Deferred.make<boolean>();
    const settingSources: Array<ReadonlyArray<string> | null> = [];
    const sdk: AgentSdk = {
      ...played,
      query: (params) =>
        Effect.andThen(
          Effect.sync(() => {
            settingSources.push(params.options.settingSources ?? null);
            Deferred.doneUnsafe(trustedAtFirstQuery, Effect.succeed(recordedIn(file, key)));
          }),
          played.query(params),
        ),
      startUp: (workingFolder) =>
        Effect.andThen(
          Effect.suspend(() => Deferred.succeed(trustedAtStartUp, recordedIn(file, key))),
          played.startUp(workingFolder),
        ),
    };
    return { sdk, trustedAtFirstQuery, trustedAtStartUp, settingSources } satisfies Watched;
  });

const hostWith = (
  folders: Folders,
  sdk: AgentSdk,
  change?: (module: HostModule) => HostModule,
  inFolder?: string,
) =>
  Effect.gen(function* () {
    const dataFolder = inFolder ?? (yield* throwawayFolder("dm-bench-trust-data-"));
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

// A sleep for `millis` that began at this instant, as a lock retry's does; the Turn's own
// sleeps, seen before, do not count even when they fall due as soon.
const sleepBegunFor = (seen: Set<unknown>, millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      const begun = sleeps.some(([at, latch]) => !seen.has(latch) && at === timestamp + millis);
      sleeps.forEach(([, latch]) => seen.add(latch));
      return begun;
    }),
  );

const sleepDueAt = (millis: number) =>
  TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      const { sleeps, timestamp } = clock.stateUnsafe();
      return sleeps.some(([at]) => at === timestamp + millis);
    }),
  );

const throwing = (): Effect.Effect<void> => {
  throw new Error("A fault of the test's own.");
};

const untilSleepDueAt = Effect.fnUntraced(function* (client: HostClient, millis: number) {
  for (let asked = 0; !(yield* sleepDueAt(millis)); asked += 1) {
    if (asked > 100_000) {
      return yield* Effect.die(new Error("The wait for the operation did not begin."));
    }
    yield* client.DescribeHost();
  }
});

const withAdapter = (
  module: HostModule,
  change: (adapter: HarnessAdapter) => HarnessAdapter,
): HostModule => {
  const { harnessAdapter } = module;
  return harnessAdapter === undefined
    ? module
    : { ...module, harnessAdapter: (host) => change(harnessAdapter(host)) };
};

const withRecordTrust = (
  module: HostModule,
  recordTrust: NonNullable<HarnessAdapter["recordTrust"]>,
): HostModule => withAdapter(module, (adapter) => ({ ...adapter, recordTrust }));

const untilQueried = Effect.fnUntraced(function* (
  client: HostClient,
  watched: Watched,
  atLockWait: () => void = () => {},
) {
  let moves = 0;
  const seen = new Set<unknown>();
  for (let asked = 0; !(yield* Deferred.isDone(watched.trustedAtFirstQuery)); asked += 1) {
    if (asked > 100_000) {
      return yield* Effect.die(new Error("The query did not begin."));
    }
    if (yield* sleepBegunFor(seen, 100)) {
      if (moves === 0) {
        atLockWait();
      }
      moves += 1;
      yield* TestClock.adjust("100 millis");
    } else {
      yield* client.DescribeHost();
    }
  }
  return { recorded: yield* Deferred.await(watched.trustedAtFirstQuery), moves };
});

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

const turnIn = Effect.fnUntraced(function* (folders: Folders, folder: string, key = folder) {
  const watched = yield* sdkThatObservesTrust(folders.file, key);
  const client = yield* hostWith(folders, watched.sdk);
  const sessionId = yield* sendIn(client, folder);
  const { recorded } = yield* untilQueried(client, watched);
  const end = yield* playedToTheEnd(client, sessionId);
  return { recorded, end, watched };
});

const keysAfterATurnIn = (folder: string) =>
  Effect.gen(function* () {
    const folders = yield* claudeCodeFolders();
    yield* turnIn(folders, folder);
    assert.deepStrictEqual(leftBeside(folders), []);
    return trustedKeys(folders.file);
  });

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
      const watched = yield* sdkThatObservesTrust(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk);
      const { id: projectId } = yield* client.ProjectForFolder({ folder: project });
      const { id: sessionId } = yield* client.StartSession({ projectId });

      yield* client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead);

      assert.isTrue(yield* Deferred.await(watched.trustedAtStartUp));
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

        assert.deepStrictEqual(trustedKeys(folders.file), [link, realpathSync(project)].toSorted());
        assert.deepStrictEqual(configIn(folders.file), {
          ...config,
          projects: {
            ...otherFolders,
            [link]: { hasTrustDialogAccepted: true },
            [realpathSync(project)]: { hasTrustDialogAccepted: true },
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
        const repository = makeRepository(yield* throwawayFolder("dm-bench-trust-repository-"));
        const subfolder = join(repository, "sub");
        mkdirSync(subfolder);
        const worktree = join(yield* throwawayFolder("dm-bench-trust-worktrees-"), "worktree");
        gitIn(repository, "worktree", "add", "--quiet", "-b", "other", worktree);
        const root = realpathSync(repository);

        assert.deepStrictEqual(
          yield* keysAfterATurnIn(repository),
          [...new Set([repository, root])].toSorted(),
        );
        assert.deepStrictEqual(
          yield* keysAfterATurnIn(subfolder),
          [...new Set([subfolder, realpathSync(subfolder), root])].toSorted(),
        );
        assert.deepStrictEqual(
          yield* keysAfterATurnIn(worktree),
          [...new Set([worktree, realpathSync(worktree), root])].toSorted(),
        );
      }),
  );

  it.effect(
    "records the checkout `core.worktree` names, to its last character, as the root of a repository whose Git folder lies elsewhere",
    () =>
      Effect.gen(function* () {
        const parent = realpathSync(yield* throwawayFolder("dm-bench-trust-separated-"));
        const metadata = join(parent, "git", "tracker");
        const main = join(parent, "main ");
        mkdirSync(join(parent, "main"));
        mkdirSync(metadata, { recursive: true });
        mkdirSync(join(main, "sub"), { recursive: true });
        gitIn(metadata, "init", "--quiet", "--initial-branch=main");
        gitIn(metadata, "config", "core.worktree", main);
        writeFileSync(join(main, ".git"), `gitdir: ${join(metadata, ".git")}\n`);
        writeFileSync(join(main, "README.md"), "A repository.\n");
        gitIn(main, "add", "--all");
        gitIn(main, "commit", "--quiet", "--message", "The first commit");
        const linked = join(parent, "linked");
        gitIn(main, "worktree", "add", "--quiet", "-b", "linked", linked);

        const subfolderFolders = yield* claudeCodeFolders();
        yield* turnIn(subfolderFolders, join(main, "sub"));
        const linkedFolders = yield* claudeCodeFolders();
        yield* turnIn(linkedFolders, linked);

        assert.deepStrictEqual(trustedKeys(subfolderFolders.file), [main, join(main, "sub")]);
        assert.deepStrictEqual(trustedKeys(linkedFolders.file), [linked, main].toSorted());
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
          [...new Set([project, realpathSync(project)])].toSorted(),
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

        assert.notInclude(trustedKeys(folders.file), realpathSync(other));
        assert.deepStrictEqual(
          trustedKeys(folders.file),
          [
            ...new Set([
              forged,
              realpathSync(forged),
              forgedToWorktree,
              realpathSync(forgedToWorktree),
            ]),
          ].toSorted(),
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

  it.effect(
    "writes nothing for a home folder that is a linked worktree of a repository elsewhere",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const repository = makeRepository(yield* throwawayFolder("dm-bench-trust-repository-"));
        const home = join(yield* throwawayFolder("dm-bench-trust-homes-"), "home");
        gitIn(repository, "worktree", "add", "--quiet", "-b", "home", home);

        const { end } = yield* turnIn({ ...folders, home }, home);

        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
        assert.strictEqual(end.reason, "completed");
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
      assert.include(trustedKeys(elsewhere), realpathSync(project));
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
            [realpathSync(project)]: { hasTrustDialogAccepted: true },
          },
        });
        const folders = yield* claudeCodeFolders(recorded);
        const changedAt = statSync(folders.file).mtimeMs;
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
        const secret = "sk-ant-a-secret-of-the-test";
        const notJsonText = `{ "primaryApiKey": "${secret}", this is not JSON`;
        const listOfProjects = JSON.stringify({ projects: [project] });
        const missing = yield* claudeCodeFolders(null);
        const notJson = yield* claudeCodeFolders(notJsonText);
        const projectsNoObject = yield* claudeCodeFolders(listOfProjects);
        logged.length = 0;

        const ends = [
          yield* turnIn(notJson, project),
          yield* turnIn(missing, project),
          yield* turnIn(projectsNoObject, project),
        ].map(({ end }) => end.reason);

        assert.isFalse(existsSync(missing.file));
        assert.strictEqual(readFileSync(notJson.file, "utf8"), notJsonText);
        assert.strictEqual(readFileSync(projectsNoObject.file, "utf8"), listOfProjects);
        assert.deepStrictEqual(ends, ["completed", "completed", "completed"]);
        assert.lengthOf(trustLogged(), 3);
        assert.notInclude(logged.join("\n"), secret);
        for (const folders of [missing, notJson, projectsNoObject]) {
          assert.deepStrictEqual(leftBeside(folders), []);
        }
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "leaves an entry that is no object as it is, says so in the log, and records the other keys",
    () =>
      Effect.gen(function* () {
        const repository = makeRepository(yield* throwawayFolder("dm-bench-trust-repository-"));
        const subfolder = join(repository, "sub");
        mkdirSync(subfolder);
        const scalars = Object.fromEntries(
          [subfolder, realpathSync(subfolder)].map((key) => [key, "trusted"]),
        );
        const folders = yield* claudeCodeFolders(JSON.stringify({ projects: scalars }));
        logged.length = 0;

        const { end } = yield* turnIn(folders, subfolder);

        assert.deepStrictEqual(configIn(folders.file), {
          projects: { ...scalars, [realpathSync(repository)]: { hasTrustDialogAccepted: true } },
        });
        assert.isTrue(logged.some((line) => line.includes("holds no object for these keys")));
        assert.strictEqual(end.reason, "completed");
        assert.deepStrictEqual(leftBeside(folders), []);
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
        const watched = yield* sdkThatObservesTrust(folders.file, project);
        const client = yield* hostWith(folders, watched.sdk);
        const sessionId = yield* sendIn(client, project);

        const { moves, recorded } = yield* untilQueried(client, watched);
        const end = yield* playedToTheEnd(client, sessionId);

        assert.isFalse(recorded);
        assert.strictEqual(moves, 5);
        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
        assert.isTrue(trustLogged().some((line) => line.includes("Another program holds")));
        assert.strictEqual(end.reason, "completed");
        assert.deepStrictEqual(leftBeside(folders), [".claude.json.lock"]);
        rmdirSync(lock);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "writes once another program lets go of the lock in time, onto what that program wrote, and leaves no lock",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const lock = `${folders.file}.lock`;
        mkdirSync(lock);
        const watched = yield* sdkThatObservesTrust(folders.file, project);
        const client = yield* hostWith(folders, watched.sdk);
        yield* sendIn(client, project);
        const writtenMeanwhile = {
          ...config,
          addedMeanwhile: true,
          projects: { ...otherFolders, [project]: { allowedTools: ["Bash(pwd)"] } },
        };

        const { moves, recorded } = yield* untilQueried(client, watched, () => {
          writeFileSync(folders.file, JSON.stringify(writtenMeanwhile));
          rmdirSync(lock);
        });

        assert.isTrue(recorded);
        assert.isAbove(moves, 0);
        assert.deepStrictEqual(configIn(folders.file), {
          ...writtenMeanwhile,
          projects: {
            ...otherFolders,
            [project]: { allowedTools: ["Bash(pwd)"], hasTrustDialogAccepted: true },
            ...(realpathSync(project) === project
              ? null
              : { [realpathSync(project)]: { hasTrustDialogAccepted: true } }),
          },
        });
        assert.deepStrictEqual(leftBeside(folders), []);
      }),
  );

  it.effect("leaves both entries after two Turns start at once in two folders", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const first = yield* throwawayFolder("dm-bench-trust-project-");
      const second = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* sdkThatObservesTrust(folders.file, first);
      const client = yield* hostWith(folders, watched.sdk);

      const sessions = yield* Effect.all([sendIn(client, first), sendIn(client, second)], {
        concurrency: "unbounded",
      });
      const both = () =>
        [realpathSync(first), realpathSync(second)].every((key) =>
          trustedKeys(folders.file).includes(key),
        );
      for (let asked = 0; !both() && asked < 100_000; asked += 1) {
        yield* client.DescribeHost();
      }
      const ends = yield* Effect.forEach(sessions, (sessionId) =>
        playedToTheEnd(client, sessionId),
      );

      assert.includeMembers(
        [...trustedKeys(folders.file)],
        [realpathSync(first), realpathSync(second)],
      );
      assert.deepStrictEqual(
        ends.map(({ reason }) => reason),
        ["completed", "completed"],
      );
      assert.deepStrictEqual(leftBeside(folders), []);
    }),
  );

  it.effect(
    "leaves both entries after two Turns start at once in two folders whose files lead to one file",
    () =>
      Effect.gen(function* () {
        const target = join(yield* throwawayFolder("dm-bench-trust-target-"), "claude.json");
        writeFileSync(target, configText, { mode: 0o600 });
        const projects = [
          yield* throwawayFolder("dm-bench-trust-project-"),
          yield* throwawayFolder("dm-bench-trust-project-"),
        ];
        for (const project of projects) {
          mkdirSync(join(project, "config"));
          symlinkSync(target, join(project, "config", ".claude.json"));
        }
        const home = yield* throwawayFolder("dm-bench-trust-home-");
        const folders = { home, configDir: "config", file: target };
        const watched = yield* sdkThatObservesTrust(target, projects[0] ?? "");
        const client = yield* hostWith(folders, watched.sdk);

        yield* Effect.forEach(projects, (project) => sendIn(client, project), {
          concurrency: "unbounded",
        });
        const keys = projects.map((project) => realpathSync(project));
        for (
          let asked = 0;
          !keys.every((key) => trustedKeys(target).includes(key)) && asked < 100_000;
          asked += 1
        ) {
          yield* client.DescribeHost();
        }

        assert.includeMembers([...trustedKeys(target)], keys);
      }),
  );

  it.effect("holds a Turn for 1.5 seconds and no longer when the operation does not return", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* sdkThatObservesTrust(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk, (module) =>
        withRecordTrust(module, () => Effect.never),
      );
      const sessionId = yield* sendIn(client, project);
      yield* untilSleepDueAt(client, 1500);

      yield* TestClock.adjust("1499 millis");
      for (let asked = 0; asked < 50; asked += 1) {
        yield* client.DescribeHost();
      }
      const heldAt1499 = !(yield* Deferred.isDone(watched.trustedAtFirstQuery));
      yield* TestClock.adjust("1 millis");
      yield* Deferred.await(watched.trustedAtFirstQuery);
      const end = yield* playedToTheEnd(client, sessionId);

      assert.isTrue(heldAt1499);
      assert.strictEqual(end.reason, "completed");
    }),
  );

  it.effect(
    "holds a Turn for 1.5 seconds and no longer when the operation cannot be interrupted, and says so in the log",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const project = yield* throwawayFolder("dm-bench-trust-project-");
        const watched = yield* sdkThatObservesTrust(folders.file, project);
        const release = yield* Deferred.make<void>();
        const client = yield* hostWith(folders, watched.sdk, (module) =>
          withRecordTrust(module, () => Effect.uninterruptible(Deferred.await(release))),
        );
        yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
        logged.length = 0;
        const sessionId = yield* sendIn(client, project);
        yield* untilSleepDueAt(client, 1500);

        yield* TestClock.adjust("1499 millis");
        for (let asked = 0; asked < 50; asked += 1) {
          yield* client.DescribeHost();
        }
        const heldAt1499 = !(yield* Deferred.isDone(watched.trustedAtFirstQuery));
        yield* TestClock.adjust("1 millis");
        yield* Deferred.await(watched.trustedAtFirstQuery);
        const end = yield* playedToTheEnd(client, sessionId);

        assert.isTrue(heldAt1499);
        assert.strictEqual(end.reason, "completed");
        assert.isTrue(trustLogged().some((line) => line.includes("within its limit")));
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect(
    "logs an operation that dies or throws as it is called, and the Turns and the asking run",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        logged.length = 0;
        const ends = [];
        for (const recordTrust of [() => Effect.die(new Error("A defect.")), throwing]) {
          const project = yield* throwawayFolder("dm-bench-trust-project-");
          const watched = yield* sdkThatObservesTrust(folders.file, project);
          const client = yield* hostWith(folders, watched.sdk, (module) =>
            withRecordTrust(module, recordTrust),
          );
          const sessionId = yield* sendIn(client, project);
          yield* client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead);
          yield* Deferred.await(watched.trustedAtStartUp);
          yield* Deferred.await(watched.trustedAtFirstQuery);
          ends.push((yield* playedToTheEnd(client, sessionId)).reason);
        }

        assert.deepStrictEqual(ends, ["completed", "completed"]);
        assert.lengthOf(trustLogged(), 4);
      }).pipe(Effect.provide(keepingTheLog)),
  );

  it.effect("calls a Harness Adapter without the operation for nothing, and the Turn runs", () =>
    Effect.gen(function* () {
      const folders = yield* claudeCodeFolders();
      const project = yield* throwawayFolder("dm-bench-trust-project-");
      const watched = yield* sdkThatObservesTrust(folders.file, project);
      const client = yield* hostWith(folders, watched.sdk, (module) =>
        withAdapter(module, ({ recordTrust: _recorded, ...adapter }) => adapter),
      );
      const sessionId = yield* sendIn(client, project);

      yield* Deferred.await(watched.trustedAtFirstQuery);
      const end = yield* playedToTheEnd(client, sessionId);

      assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
      assert.strictEqual(end.reason, "completed");
    }),
  );

  it("runs every test with a CLAUDE_CONFIG_DIR that names a folder that does not exist", () => {
    const configDir = process.env["CLAUDE_CONFIG_DIR"] ?? "";

    assert.include(configDir, "dm-bench-tests-");
    assert.isFalse(existsSync(configDir));
  });
});

/** An Agent SDK that notes the keys recorded in the file as each query and each start-up begin. */
const sdkThatNotesTrust = (file: string) => {
  const played = replayRecording(recording);
  const atQueries: Array<ReadonlyArray<string>> = [];
  const atStartUps: Array<ReadonlyArray<string>> = [];
  const keysNow = () => (existsSync(file) ? trustedKeys(file) : []);
  const sdk: AgentSdk = {
    ...played,
    query: (params) =>
      Effect.andThen(
        Effect.sync(() => atQueries.push(keysNow())),
        played.query(params),
      ),
    startUp: (workingFolder) =>
      Effect.andThen(
        Effect.sync(() => atStartUps.push(keysNow())),
        played.startUp(workingFolder),
      ),
  };
  return { sdk, atQueries, atStartUps };
};

type Noted = ReturnType<typeof sdkThatNotesTrust>;

/** A Turn in the folder to its end, with the keys recorded as its query began. */
const noteATurnIn = Effect.fnUntraced(function* (client: HostClient, noted: Noted, folder: string) {
  const before = noted.atQueries.length;
  const sessionId = yield* sendIn(client, folder);
  for (let asked = 0; noted.atQueries.length === before; asked += 1) {
    if (asked > 100_000) {
      return yield* Effect.die(new Error("The query did not begin."));
    }
    yield* client.DescribeHost();
  }
  const end = yield* playedToTheEnd(client, sessionId);
  return { keys: noted.atQueries[before] ?? [], end: end.reason };
});

describe("the switches for Project Trust", () => {
  it.effect(
    "record nothing while Project Trust is off for all Projects, for one Project, or for both, and a write once both are on again; a second Project is not touched by the first one's switch",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const app = yield* throwawayFolder("dm-bench-trust-project-");
        const site = yield* throwawayFolder("dm-bench-trust-project-");
        const noted = sdkThatNotesTrust(folders.file);
        const client = yield* hostWith(folders, noted.sdk);
        const { id: appId } = yield* client.ProjectForFolder({ folder: app });
        const fileNow = () => readFileSync(folders.file, "utf8");

        yield* client.ChangeBenchSettings({ projectTrust: false });
        const offForAll = yield* noteATurnIn(client, noted, app);
        yield* client.ChangeBenchSettings({ projectTrust: true });
        yield* client.ChangeProjectTrust({ projectId: appId, projectTrust: false });
        const offForApp = yield* noteATurnIn(client, noted, app);
        const fileWhileOff = fileNow();
        const siteBeside = yield* noteATurnIn(client, noted, site);
        const fileBeforeBoth = fileNow();
        yield* client.ChangeBenchSettings({ projectTrust: false });
        const offForBoth = yield* noteATurnIn(client, noted, app);
        const fileAfterBoth = fileNow();
        yield* client.ChangeBenchSettings({ projectTrust: true });
        yield* client.ChangeProjectTrust({ projectId: appId, projectTrust: true });
        const onAgain = yield* noteATurnIn(client, noted, app);

        assert.deepStrictEqual([offForAll.keys, offForApp.keys], [[], []]);
        assert.strictEqual(fileWhileOff, configText);
        assert.include(siteBeside.keys, realpathSync(site));
        assert.notInclude(siteBeside.keys, realpathSync(app));
        assert.strictEqual(fileAfterBoth, fileBeforeBoth);
        assert.deepStrictEqual(offForBoth.keys, siteBeside.keys);
        assert.includeMembers([...onAgain.keys], [realpathSync(app), realpathSync(site)]);
        assert.deepStrictEqual(
          [offForAll, offForApp, siteBeside, offForBoth, onAgain].map(({ end }) => end),
          ["completed", "completed", "completed", "completed", "completed"],
        );
        assert.deepStrictEqual(leftBeside(folders), []);
      }),
  );

  it.effect(
    "record nothing before Claude Code is asked what it offers in a folder while Project Trust is off",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const noted = sdkThatNotesTrust(folders.file);
        const client = yield* hostWith(folders, noted.sdk);
        const asked = Effect.fnUntraced(function* (folder: string) {
          const { id: projectId } = yield* client.ProjectForFolder({ folder });
          const { id: sessionId } = yield* client.StartSession({ projectId });
          yield* client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead);
          return projectId;
        });

        yield* client.ChangeBenchSettings({ projectTrust: false });
        yield* asked(yield* throwawayFolder("dm-bench-trust-project-"));
        yield* client.ChangeBenchSettings({ projectTrust: true });
        const offForOne = yield* throwawayFolder("dm-bench-trust-project-");
        const { id: projectId } = yield* client.ProjectForFolder({ folder: offForOne });
        yield* client.ChangeProjectTrust({ projectId, projectTrust: false });
        yield* asked(offForOne);

        assert.deepStrictEqual(noted.atStartUps, [[], []]);
        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
      }),
  );

  it.effect(
    "keep both switches across a restart of the Host: no write after it, and a write once both are on again",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const app = yield* throwawayFolder("dm-bench-trust-project-");
        const dataFolder = yield* throwawayFolder("dm-bench-trust-data-");
        const projectId = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* hostWith(
              folders,
              sdkThatNotesTrust(folders.file).sdk,
              undefined,
              dataFolder,
            );
            const { id } = yield* client.ProjectForFolder({ folder: app });
            yield* client.ChangeBenchSettings({ projectTrust: false });
            yield* client.ChangeProjectTrust({ projectId: id, projectTrust: false });
            return id;
          }),
        );
        const noted = sdkThatNotesTrust(folders.file);
        const client = yield* hostWith(folders, noted.sdk, undefined, dataFolder);

        const afterRestart = yield* noteATurnIn(client, noted, app);
        yield* client.ChangeBenchSettings({ projectTrust: true });
        const projectStillOff = yield* noteATurnIn(client, noted, app);
        yield* client.ChangeProjectTrust({ projectId, projectTrust: true });
        const bothOn = yield* noteATurnIn(client, noted, app);

        assert.deepStrictEqual([afterRestart.keys, projectStillOff.keys], [[], []]);
        assert.include(bothOn.keys, realpathSync(app));
      }),
  );

  it.effect(
    "record nothing when the switches cannot be read, say so in the log, and the Turn runs",
    () =>
      Effect.gen(function* () {
        const folders = yield* claudeCodeFolders();
        const app = yield* throwawayFolder("dm-bench-trust-project-");
        const dataFolder = yield* throwawayFolder("dm-bench-trust-data-");
        const noted = sdkThatNotesTrust(folders.file);
        const client = yield* hostWith(folders, noted.sdk, undefined, dataFolder);
        yield* client.ProjectForFolder({ folder: app });
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        db.exec("DROP TABLE bench_settings");
        db.close();
        logged.length = 0;

        const { end, keys } = yield* noteATurnIn(client, noted, app);

        assert.deepStrictEqual(keys, []);
        assert.strictEqual(readFileSync(folders.file, "utf8"), configText);
        assert.isTrue(trustLogged().some((line) => line.includes("could not be read")));
        assert.strictEqual(end, "completed");
      }).pipe(Effect.provide(keepingTheLog)),
  );
});
