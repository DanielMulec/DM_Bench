import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import { projectFolderName } from "../src/scrubbing.ts";
import type { AgentSdk } from "../src/host.ts";
import {
  awaitStartUp,
  deleteNow,
  followRows,
  NoConversationNamed,
  sendEach,
} from "./journey-steps.ts";
import type { JourneyOptions, JourneyResult } from "./journey-types.ts";
import { claudeProcesses, stillRunning } from "./processes.ts";

/** The cheapest Model. */
export const cheapestModel = "haiku";

const claudeCodePlansFolder = join(
  process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
  "plans",
);

const plansNow = (): ReadonlySet<string> => {
  try {
    return new Set(readdirSync(claudeCodePlansFolder));
  } catch {
    return new Set();
  }
};

/**
 * Notes the plan files in Claude Code's own folder of plans now; the paths of those that
 * came after, which Claude Code's plan mode wrote meanwhile, once asked.
 */
export const watchPlans = (): (() => ReadonlyArray<string>) => {
  const before = plansNow();
  return () =>
    [...plansNow()].flatMap((file) =>
      before.has(file) ? [] : [join(claudeCodePlansFolder, file)],
    );
};

const isConversationUuid = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

/** The file of the Project's own that the journey of a delete writes before the first message. */
export const projectsOwnFile = "notes-of-the-project.txt";

/**
 * Runs the journey against the Harness behind `sdk`: a Host on a throwaway Data Folder, a
 * Project for an empty scratch folder, a Session and the messages, one Turn each. It runs on
 * real time and spends the user's usage.
 */
export const liveJourney = Effect.fn("liveJourney")(function* (
  sdk: AgentSdk,
  messages: ReadonlyArray<string>,
  options: JourneyOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  if (options.askRules !== undefined) {
    mkdirSync(join(workingFolder, ".claude"));
    writeFileSync(
      join(workingFolder, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { ask: options.askRules } }),
    );
  }
  if (options.cutLastTurn === "delete") {
    writeFileSync(join(workingFolder, projectsOwnFile), "The Project's own notes.\n");
  }
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const lostFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-lost-" });
  const loseConversation = (conversationId: string | null) =>
    Effect.gen(function* () {
      if (conversationId === null || !isConversationUuid(conversationId)) {
        return yield* new NoConversationNamed({ workingFolder });
      }
      const claudeFolder = process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude");
      const projectFolder = projectFolderName(realpathSync(workingFolder));
      const file = join(claudeFolder, "projects", projectFolder, `${conversationId}.jsonl`);
      yield* fs.rename(file, join(lostFolder, `${conversationId}.jsonl`));
    });
  const hostOn = startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk })],
  });

  const { sessionId, ...sent } = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* hostOn;
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const session = yield* client.StartSession({ projectId: project.id });
      const rows = yield* followRows(client, session.id);
      const startUp = yield* awaitStartUp(client, session.id);
      yield* client.ChangeSessionSettings({
        sessionId: session.id,
        ...(options.permissionMode === undefined
          ? null
          : { permissionMode: options.permissionMode }),
        ...(options.plan === undefined ? null : { plan: options.plan }),
        ...(options.picks === undefined ? null : { picks: options.picks }),
      });
      const sent = yield* sendEach(
        client,
        session.id,
        messages,
        options,
        loseConversation,
        () => readdirSync(workingFolder),
        (conversationId) =>
          options.betweenTurns === undefined
            ? Effect.void
            : options.betweenTurns({
                client,
                sessionId: session.id,
                conversationId,
                workingFolder,
                awaitTitle: rows.awaitTitle(),
              }),
      );
      if (options.awaitTitle === true) {
        yield* rows.awaitTitle();
      }
      const deleted =
        options.cutLastTurn === "delete" ? yield* deleteNow(client, session.id) : undefined;
      const settingsAfter =
        deleted === undefined
          ? (yield* client
              .OpenSessionSettings({ sessionId: session.id })
              .pipe(Stream.runHead, Effect.map(Option.getOrThrow))).settings
          : undefined;
      return {
        sessionId: session.id,
        ...startUp,
        ...sent,
        deleted,
        rowsTold: [...rows.rows],
        settingsAfter,
      };
    }),
  );
  const leftAfterStop = [
    ...new Set([...stillRunning(sent.runningDuringTurn), ...claudeProcesses()]),
  ];
  const afterRestart =
    options.cutLastTurn === "stopHost"
      ? yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn;
            const client = yield* connectToHost({ url: host.url, access });
            const head = yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
            return Option.isSome(head) && head.value._tag === "WholeSession"
              ? head.value
              : undefined;
          }),
        )
      : undefined;
  return {
    ...sent,
    leftAfterStop,
    afterRestart,
    workingFolder: [realpathSync(workingFolder), workingFolder],
    inWorkingFolder: yield* fs.readDirectory(workingFolder),
  } satisfies JourneyResult;
}, Effect.provide(NodeFileSystem.layer));
