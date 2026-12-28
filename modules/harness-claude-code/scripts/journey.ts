import { connectToHost, hostImagesOf } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { NodeFileSystem } from "@effect/platform-node";
import { Console, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import { projectFolderName } from "../src/scrubbing.ts";
import { isUuid } from "../src/uuid.ts";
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

const claudeCodesOwnFolder = (name: string) =>
  join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), name);

const entriesNow = (folder: string): ReadonlySet<string> => {
  try {
    return new Set(readdirSync(folder));
  } catch {
    return new Set();
  }
};

const watchFolder = (folder: string): (() => ReadonlyArray<string>) => {
  const before = entriesNow(folder);
  return () =>
    [...entriesNow(folder)].flatMap((entry) => (before.has(entry) ? [] : [join(folder, entry)]));
};

/**
 * Notes the plan files in Claude Code's own folder of plans now; the paths of those that
 * came after, which Claude Code's plan mode wrote meanwhile, once asked.
 */
export const watchPlans = (): (() => ReadonlyArray<string>) =>
  watchFolder(claudeCodesOwnFolder("plans"));

/**
 * Notes the folders in Claude Code's own folder of tasks now, where it keeps the todo list of
 * its tools that change one todo under the conversation's id; once asked, the paths of those
 * that came after for the conversations named, which the run's own conversations wrote.
 */
export const watchTaskLists = (): ((
  conversations: ReadonlySet<string>,
) => ReadonlyArray<string>) => {
  const folder = claudeCodesOwnFolder("tasks");
  const after = watchFolder(folder);
  return (conversations) =>
    after().filter((path) => conversations.has(path.slice(folder.length + 1)));
};

/** Tells what Claude Code left in its own folders during a run, to be removed. */
export const tellWhatToRemove = Effect.fnUntraced(function* (left: {
  readonly plans: ReadonlyArray<string>;
  readonly taskLists: ReadonlyArray<string>;
}) {
  for (const plan of left.plans) {
    yield* Console.log(`Plan mode left this plan file; remove it: ${plan}`);
  }
  for (const taskList of left.taskLists) {
    yield* Console.log(`Claude Code's todo tools left this list of tasks; remove it: ${taskList}`);
  }
});

/**
 * The command of the scratch folder's own that a journey with `ownCommand` writes into the
 * folder's commands of Claude Code (`.claude/commands/`), under a name no command of the user's
 * has: its name, the description and the hint for its arguments its file gives Claude Code, and
 * what Claude Code is to do with it.
 */
export const foldersOwnCommand = {
  name: "scratch-greeting",
  description: "Greets someone by name, in one word and the name",
  argumentHint: "<name>",
  prompt: "Reply with the single word hello, then the name $ARGUMENTS, and nothing else.",
} as const;

const writeOwnCommand = (workingFolder: string) => {
  const commands = join(workingFolder, ".claude", "commands");
  mkdirSync(commands, { recursive: true });
  const { argumentHint, description, name, prompt } = foldersOwnCommand;
  writeFileSync(
    join(commands, `${name}.md`),
    `---\ndescription: ${description}\nargument-hint: ${argumentHint}\n---\n${prompt}\n`,
  );
};

/** The file of the Project's own that the journey of a delete writes before the first message. */
export const projectsOwnFile = "notes-of-the-project.txt";

/**
 * Runs the journey against the Harness behind `sdk`, one Turn for each message. It runs on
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
  if (options.ownCommand === true) {
    writeOwnCommand(workingFolder);
  }
  if (options.askRules !== undefined) {
    mkdirSync(join(workingFolder, ".claude"), { recursive: true });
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
      if (conversationId === null || !isUuid(conversationId)) {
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
      const hostImages = hostImagesOf({ url: host.url, access });
      const imagesOf = (index: number) =>
        Effect.forEach(index === 0 ? (options.images ?? []) : [], (file) =>
          Effect.map(
            hostImages.store(new Uint8Array(readFileSync(file))),
            (stored): string => stored.id,
          ),
        ).pipe(
          Effect.mapError((failure) => new Error(JSON.stringify(failure))),
          Effect.orDie,
        );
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
          Effect.andThen(
            options.modeAfterFirst === undefined
              ? Effect.void
              : client
                  .ChangeSessionSettings({
                    sessionId: session.id,
                    permissionMode: options.modeAfterFirst,
                  })
                  .pipe(Effect.orDie),
            options.betweenTurns === undefined
              ? Effect.void
              : options.betweenTurns({
                  client,
                  sessionId: session.id,
                  conversationId,
                  workingFolder,
                  awaitTitle: rows.awaitTitle(),
                }),
          ),
        imagesOf,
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
