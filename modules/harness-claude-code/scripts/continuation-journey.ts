import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { hostProgram, untilWhole } from "./host-program.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { cheapPicks } from "./journey.ts";
import { awaitGone, claudeProcesses, eachOnce } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

const stepsFile = "steps.txt";
const begunStep = "begun";
const doneStep = "done";

export const cutTask = `Use the Bash tool once to run this command in the foreground, exactly as it stands: \`echo ${begunStep} >> ${stepsFile}; sleep 20; echo ${doneStep} >> ${stepsFile}\`. Where you look at ${stepsFile}, use \`cat\` alone. Once it holds a line ${doneStep}, reply with the single word harbour.`;

export type CutHow = "killed" | "quit";

const ConversationLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literals(["user", "assistant"]),
    message: Schema.Struct({ content: Schema.Unknown }),
  }),
);

const kindsAndContentsIn = (folder: string): ReadonlyArray<string> =>
  (existsSync(folder) ? readdirSync(folder) : [])
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => readFileSync(join(folder, file), "utf8").split("\n"))
    .flatMap((line) =>
      Option.match(Schema.decodeOption(ConversationLine)(line), {
        onNone: () => [],
        onSome: ({ message, type }) => [`${type}: ${JSON.stringify(message.content)}`],
      }),
    );

export interface ContinuationSeen {
  readonly how: CutHow;
  /** The paths of the scratch folder Claude Code worked in, gone since. */
  readonly workingFolder: ReadonlyArray<string>;
  /** The id the Host's process had from its start, by which it was killed; none where it quit. */
  readonly pid: number | undefined;
  /** What the command had written as the Turn was cut, and at the end. */
  readonly steps: { readonly atTheCut: string; readonly atTheEnd: string };
  /** What Claude Code's conversation file held once its process was gone, and at the end. */
  readonly conversation: {
    readonly afterTheCut: ReadonlyArray<string>;
    readonly atTheEnd: ReadonlyArray<string>;
  };
  /** The Session once the Turn that goes on had ended. */
  readonly after: WholeSession;
  readonly leftAfterTheCut: ReadonlyArray<ProcessIdentity>;
  readonly leftAtTheEnd: ReadonlyArray<ProcessIdentity>;
}

/**
 * Cuts the first Turn of a Session while its command runs, by killing the Host by its process's id or by
 * the Host's own stop, then starts another Host on the Data Folder and lets the Turn go on that it starts
 * by itself. It runs on real time and spends the user's usage.
 */
export const liveContinuation = Effect.fn("liveContinuation")(function* (
  sdk: AgentSdk,
  how: CutHow,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const conversations = conversationsFolderOf(workingFolder);
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const steps = () => {
    const file = join(workingFolder, stepsFile);
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").join(", ") : "";
  };
  const hostHere = startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk })],
  });

  const cut = yield* Effect.scoped(
    Effect.gen(function* () {
      const { captureBelowIt, outlivedIt, pid, url } =
        how === "killed"
          ? yield* hostProgram(dataFolder, access)
          : {
              url: (yield* hostHere).url,
              pid: undefined,
              captureBelowIt: claudeProcesses,
              outlivedIt: () => [],
            };
      const client = yield* connectToHost({ url, access });
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      yield* awaitStartUp(client, sessionId);
      yield* client.ChangeSessionSettings({ sessionId, picks: cheapPicks });
      const itemId = SessionItemId.make(randomUUID());
      yield* client.SendMessage({ sessionId, itemId, text: cutTask });
      yield* untilWhole(client, sessionId, () => steps() === begunStep);
      return { pid, sessionId, outlivedIt, running: captureBelowIt(), atTheCut: steps() };
    }),
  );
  const leftAfterTheCut = eachOnce([...cut.outlivedIt(), ...(yield* awaitGone(cut.running))]);
  const afterTheCut = kindsAndContentsIn(conversations);

  const after = yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* connectToHost({ url: (yield* hostHere).url, access });
      return yield* untilWhole(
        client,
        cut.sessionId,
        ({ turns }) => turns.length > 1 && turns.every(({ end }) => end !== null),
      );
    }),
  );
  return {
    how,
    workingFolder: [realpathSync(workingFolder), workingFolder],
    pid: cut.pid,
    steps: { atTheCut: cut.atTheCut, atTheEnd: steps() },
    conversation: { afterTheCut, atTheEnd: kindsAndContentsIn(conversations) },
    after,
    leftAfterTheCut,
    leftAtTheEnd: yield* awaitGone(claudeProcesses()),
  } satisfies ContinuationSeen;
}, Effect.provide(NodeFileSystem.layer));
