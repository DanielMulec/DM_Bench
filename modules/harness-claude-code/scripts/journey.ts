/**
 * The journey of the Host's connection against the real Claude Code, for the live check and
 * for making a recording: a Host on a throwaway Data Folder with the Claude Code Harness
 * Adapter, a Project for an empty scratch folder, a Session and one message, followed until
 * the Turn ends; then the Host stops. It runs on real time and spends the user's usage.
 */
import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Fiber, FileSystem, Redacted, Stream } from "effect";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";

/** The cheapest Model. */
export const cheapestModel = "haiku";

interface ProcessRow {
  readonly pid: string;
  readonly ppid: string;
  readonly command: string;
}

const processes = (): ReadonlyArray<ProcessRow> =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match?.[1] === undefined || match[2] === undefined
        ? []
        : [{ pid: match[1], ppid: match[2], command: match[3] ?? "" }];
    });

// The processes below the given ones, the given ones included.
const withDescendants = (rows: ReadonlyArray<ProcessRow>, roots: ReadonlySet<string>) => {
  const below = new Set(roots);
  let grown = true;
  while (grown) {
    grown = false;
    for (const row of rows) {
      if (!below.has(row.pid) && below.has(row.ppid)) {
        below.add(row.pid);
        grown = true;
      }
    }
  }
  return rows.filter((row) => below.has(row.pid));
};

const described = (row: ProcessRow) => `${row.pid} ${row.command}`;

/**
 * The `claude` processes that descend from this process, with every process they started,
 * as `ps` lists them.
 */
export const claudeProcesses = (): ReadonlyArray<string> => {
  const rows = processes();
  const ours = withDescendants(rows, new Set([String(process.pid)]));
  const claude = ours.filter((row) => /(^|\/)claude(\s|$)/u.test(row.command));
  return withDescendants(rows, new Set(claude.map((row) => row.pid))).map(described);
};

/** Of the processes given as `claudeProcesses` described them, those that still run. */
export const stillRunning = (seen: ReadonlyArray<string>): ReadonlyArray<string> => {
  const now = new Set(processes().map(described));
  return seen.filter((entry) => now.has(entry));
};

export interface JourneyResult {
  /** Every update the Session's stream delivered, the whole Session first. */
  readonly updates: ReadonlyArray<SessionUpdate>;
  /** The id under which the message was sent. */
  readonly messageId: SessionItemId;
  /** The `claude` processes seen while the answer streamed. */
  readonly runningDuringTurn: ReadonlyArray<string>;
  /**
   * The processes left after the Host stopped: those seen while the answer streamed that
   * still run, wherever they now hang, and any `claude` process still below this one.
   */
  readonly leftAfterStop: ReadonlyArray<string>;
  /** The scratch folder Claude Code worked in, by each of its paths. */
  readonly workingFolder: ReadonlyArray<string>;
}

const turnEnded = (update: SessionUpdate): boolean =>
  update.turns.some((turn) => turn.end !== null);

export const liveJourney = Effect.fn("liveJourney")(function* (sdk: AgentSdk, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const messageId = SessionItemId.make(randomUUID());
  let runningDuringTurn: ReadonlyArray<string> = [];

  const updates = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const session = yield* client.StartSession({ projectId: project.id });
      const following = yield* client.OpenSession({ sessionId: session.id }).pipe(
        Stream.tap((update) =>
          Effect.sync(() => {
            const answering = update.items.some((item) => item.content._tag === "AnswerText");
            if (answering && runningDuringTurn.length === 0) {
              runningDuringTurn = claudeProcesses();
            }
          }),
        ),
        Stream.takeUntil(turnEnded),
        Stream.runCollect,
        Effect.timeout("3 minutes"),
        Effect.forkScoped,
      );
      yield* client.SendMessage({ sessionId: session.id, itemId: messageId, text });
      return yield* Fiber.join(following);
    }),
  );
  const paths = [realpathSync(workingFolder), workingFolder];
  return {
    updates,
    messageId,
    runningDuringTurn,
    leftAfterStop: [...new Set([...stillRunning(runningDuringTurn), ...claudeProcesses()])],
    workingFolder: paths,
  } satisfies JourneyResult;
}, Effect.provide(NodeFileSystem.layer));
