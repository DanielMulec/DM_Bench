import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { Effect, Queue, Redacted, Stream } from "effect";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claudeCodeAdapter } from "../../src/host.ts";
import type { AgentSdk } from "../../src/host.ts";
import { throwawayWorkingFolder } from "../claude-folder.ts";
import { heldOf } from "../held.ts";
import { cheapPicks } from "../journey.ts";
import { claudeProcesses } from "../processes.ts";
import type { ProcessIdentity } from "../processes.ts";
import { cheapestModelCheck } from "./check.ts";
import type { Check } from "./check.ts";

const writtenByShell = "made-by-shell.txt";

const task = `Use the Bash tool once to run exactly this command: printf 'hello\\n' > ${writtenByShell} — then reply with the single word done.`;

const gitNamingNoOtherRepository = {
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
    env: gitNamingNoOtherRepository,
    encoding: "utf8",
    timeout: 30_000,
  });

const repositoryStateBesideDmBenchsRefs = (folder: string) => ({
  index: readFileSync(join(folder, ".git", "index")).toString("base64"),
  status: gitIn(folder, "--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all"),
  head: gitIn(folder, "symbolic-ref", "HEAD") + gitIn(folder, "rev-parse", "HEAD"),
  refs: gitIn(folder, "for-each-ref", "--format=%(refname) %(objectname)")
    .split("\n")
    .filter((line) => !line.startsWith("refs/dm-bench/")),
});

type RepositoryState = ReturnType<typeof repositoryStateBesideDmBenchsRefs>;

const throwawayDataFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-live-data-"))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
);

export interface SnapshotJourneyResult {
  readonly updates: ReadonlyArray<SessionUpdate>;
  readonly before: RepositoryState;
  readonly after: RepositoryState;
  readonly benchRefs: ReadonlyArray<string>;
  readonly leftAfterStop: ReadonlyArray<ProcessIdentity>;
}

/**
 * A Turn under Full access in a Project whose folder is a new Git repository with one commit,
 * whose shell command writes a file, followed until the list of its changes arrives. It runs on
 * real time and spends the user's usage.
 */
export const liveSnapshotJourney = Effect.fn("liveSnapshotJourney")(function* (sdk: AgentSdk) {
  const dataFolder = yield* throwawayDataFolder;
  const folder = yield* throwawayWorkingFolder("dm-bench-live-repository-");
  gitIn(folder, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "README.md"), "# A throwaway repository\n");
  writeFileSync(join(folder, ".gitignore"), "*.log\n");
  gitIn(folder, "add", "--all");
  gitIn(folder, "commit", "--quiet", "--message", "The first commit");
  const before = repositoryStateBesideDmBenchsRefs(folder);
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const updates = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder });
      const session = yield* client.StartSession({ projectId: project.id });
      yield* client.ChangeSessionSettings({
        sessionId: session.id,
        permissionMode: "fullAccess",
        picks: cheapPicks,
      });
      const received = yield* Queue.unbounded<SessionUpdate>();
      yield* client.OpenSession({ sessionId: session.id }).pipe(
        Stream.runForEach((update) => Queue.offer(received, update)),
        Effect.forkScoped,
      );
      yield* client.SendMessage({
        sessionId: session.id,
        itemId: SessionItemId.make(randomUUID()),
        text: task,
      });
      const seen: Array<SessionUpdate> = [];
      const listed = () =>
        [...heldOf(seen).turns.values()].some((turn) => (turn.snapshots?.after ?? null) !== null);
      yield* Effect.gen(function* () {
        while (!listed()) {
          seen.push(yield* Queue.take(received));
        }
      }).pipe(Effect.timeout("3 minutes"));
      return seen;
    }),
  );
  return {
    updates,
    before,
    after: repositoryStateBesideDmBenchsRefs(folder),
    benchRefs: gitIn(folder, "for-each-ref", "--format=%(refname)", "refs/dm-bench/")
      .split("\n")
      .filter((line) => line.length > 0),
    leftAfterStop: claudeProcesses(),
  } satisfies SnapshotJourneyResult;
});

export const snapshotChecks = (result: SnapshotJourneyResult): ReadonlyArray<Check> => {
  const [turn] = heldOf(result.updates).turns.values();
  const { after, before } = result;
  return [
    cheapestModelCheck(result),
    ["the Turn ended as completed", turn?.end?.reason === "completed"],
    [
      "the Turn recorded its two Snapshots",
      turn?.snapshots?.before._tag === "SnapshotTaken" &&
        turn.snapshots.after?._tag === "SnapshotTaken",
    ],
    [
      "the list names the file the shell command wrote, as new with one line, and nothing else",
      JSON.stringify(
        turn?.changes?.files.map((file) => [file.path, file.change, file.lines?.added]),
      ) === JSON.stringify([[writtenByShell, "new", 1]]),
    ],
    [
      "the repository's index, HEAD and refs outside DM Bench's own are as they were",
      after.index === before.index &&
        after.head === before.head &&
        JSON.stringify(after.refs) === JSON.stringify(before.refs),
    ],
    [
      "the repository's status shows only the file the shell command wrote",
      before.status === "" && after.status === `?? ${writtenByShell}\n`,
    ],
    ["the repository holds DM Bench's two refs of the Turn", result.benchRefs.length === 2],
    ["no Claude Code process is left after the Host stopped", result.leftAfterStop.length === 0],
  ];
};
