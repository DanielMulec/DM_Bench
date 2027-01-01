import { connectToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { SettingsOfSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Clock, Duration, Effect, FileSystem, Redacted, Stream } from "effect";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter, startUpLimit } from "../src/host.ts";
import type { AgentSdk } from "../src/host.ts";
import { throwawayWorkingFolder } from "./claude-folder.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { awaitGone, claudeProcesses, eachOnce } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

export const addedSkill = "scratch-skill-added-at-rest";

const fiveMinutes = Duration.minutes(5);

const writeSkill = (workingFolder: string) => {
  const folder = join(workingFolder, ".claude", "skills", addedSkill);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: ${addedSkill}\ndescription: Replies with one word.\n---\nReply with the single word ok.\n`,
  );
};

export const slashCommandNamesIn = (
  settings: SettingsOfSession | undefined,
): ReadonlyArray<string> => (settings?.declared.slashCommands ?? []).map(({ name }) => name);

export const liveSkillAdded = Effect.fn("liveSkillAdded")(function* (sdk: AgentSdk) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  let asked = 0;
  const counting: AgentSdk = {
    ...sdk,
    startUp: (folder) =>
      Effect.suspend(() => {
        asked += 1;
        return sdk.startUp(folder);
      }),
  };
  const seen = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk: counting })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
      const told: Array<SettingsOfSession> = [];
      yield* client.OpenSessionSettings({ sessionId }).pipe(
        Stream.runForEach((settings) => Effect.sync(() => told.push(settings))),
        Effect.forkScoped,
      );
      const { declaredAtStart, leftAfterStartUp } = yield* awaitStartUp(client, sessionId);
      writeSkill(workingFolder);

      yield* client.TellSlashMenuOpened({ sessionId });
      yield* Effect.sleep("3 seconds");
      const askedBefore = asked;
      const listedBefore = told.at(-1);
      yield* Effect.sleep(Duration.sum(fiveMinutes, Duration.seconds(5)));
      yield* client.TellSlashMenuOpened({ sessionId });
      yield* client.TellSlashMenuOpened({ sessionId });
      const openedAt = yield* Clock.currentTimeMillis;
      const until = openedAt + Duration.toMillis(startUpLimit);
      const running: Array<ProcessIdentity> = [];
      while (
        !slashCommandNamesIn(told.at(-1)).includes(addedSkill) &&
        (yield* Clock.currentTimeMillis) < until
      ) {
        running.push(...claudeProcesses());
        yield* Effect.sleep("200 millis");
      }
      return {
        declaredAtStart,
        leftAfterStartUp,
        askedBefore,
        listedBefore,
        listedAfter: told.at(-1),
        tookMillis: (yield* Clock.currentTimeMillis) - openedAt,
        leftAfterTheAsking: yield* awaitGone(eachOnce(running)),
      };
    }),
  );
  return { ...seen, asked, leftAfterStop: claudeProcesses() };
}, Effect.provide(NodeFileSystem.layer));

export type SkillAdded = Effect.Success<ReturnType<typeof liveSkillAdded>>;
