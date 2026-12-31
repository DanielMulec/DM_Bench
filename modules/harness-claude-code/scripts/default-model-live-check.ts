/**
 * The live check of the Model on Default (#88) against the real Claude Code with the user's own settings:
 * run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { modelOption, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Console, Data, Duration, Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { agentSdk, claudeCodeAdapter } from "../src/host.ts";
import { throwawayWorkingFolder } from "./claude-folder.ts";
import { heldOf } from "./held.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { tellWhatToRemove, watchPlans } from "./journey.ts";
import type { Check } from "./live-checks/check.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import {
  awaitGone,
  claudeProcesses,
  described,
  isSameProcess,
  turnProcesses,
} from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

interface Seen {
  readonly what: string;
  /** The Models Claude Code names in the Turn's usage. */
  readonly models: ReadonlyArray<string>;
  /** Claude Code itself once the Turn had ended. */
  readonly processes: ReadonlyArray<ProcessIdentity>;
}

const turnLimit = Duration.minutes(3);

const journeyLimit = Duration.sum(Duration.times(turnLimit, 5), Duration.minutes(5));

class JourneyFailed extends Data.TaggedError("JourneyFailed")<{ readonly message: string }> {}

const modelsOfATurn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  text: string,
) {
  const received = yield* Stream.toQueue(client.OpenSession({ sessionId }), {
    capacity: "unbounded",
  });
  const updates: Array<SessionUpdate> = [];
  const settled = () => [...heldOf(updates).turns.values()];
  const next = Queue.take(received).pipe(
    Effect.catchTag("Done", () =>
      Effect.fail(
        new JourneyFailed({ message: "The Session's stream ended before its Turn did." }),
      ),
    ),
    Effect.map((update) => updates.push(update)),
  );
  return yield* Effect.gen(function* () {
    yield* next;
    const before = settled().length;
    yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
    while (!(settled().length > before && settled().every((turn) => turn.end !== null))) {
      yield* next;
    }
    return settled().at(-1)?.usage?.models ?? [];
  }).pipe(
    Effect.timeoutOrElse({
      duration: turnLimit,
      orElse: () =>
        Effect.fail(
          new JourneyFailed({
            message: `The Turn "${text}" did not end within ${Duration.format(turnLimit)}.`,
          }),
        ),
    }),
  );
}, Effect.scoped);

const offeredModelNotIn = (
  offered: ReadonlyArray<string>,
  onDefault: ReadonlyArray<string>,
): string | undefined =>
  offered.find((model) => onDefault.every((running) => !running.includes(model)));

const journey = Effect.fn("defaultModelJourney")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* throwawayWorkingFolder();
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  const onHost = <A, E, R>(use: (client: HostClient) => Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* startHost({
          dataFolder,
          port: 0,
          access,
          modules: [claudeCodeAdapter({ sdk: agentSdk })],
        });
        return yield* use(yield* connectToHost({ url: host.url, access }));
      }),
    );
  const seen: Array<Seen> = [];
  const run = (client: HostClient, sessionId: SessionId, what: string) =>
    Effect.gen(function* () {
      const models = yield* modelsOfATurn(
        client,
        sessionId,
        `Reply with the single word ${seen.length + 1}.`,
      );
      seen.push({ what, models, processes: turnProcesses() });
      return models;
    });
  const { sessionId, other } = yield* onHost((client) =>
    Effect.gen(function* () {
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id } = yield* client.StartSession({ projectId: project.id });
      const { declaredAtStart } = yield* awaitStartUp(client, id);
      const offered =
        declaredAtStart?.declared.options
          .find((option) => option.id === modelOption)
          ?.values.map((value) => value.id) ?? [];
      yield* client.ChangeSessionSettings({ sessionId: id, permissionMode: "askForApproval" });
      const onDefault = yield* run(client, id, "on Default");
      const other = offeredModelNotIn(offered, onDefault);
      if (other === undefined) {
        return yield* new JourneyFailed({
          message: `No offered Model (${offered.join(", ")}) is other than Default's ${onDefault.join(", ")}.`,
        });
      }
      yield* client.ChangeSessionSettings({ sessionId: id, picks: { [modelOption]: other } });
      yield* run(client, id, `on ${other}`);
      yield* client.ChangeSessionSettings({ sessionId: id, picks: { [modelOption]: null } });
      yield* run(client, id, "on Default again");
      yield* client.ChangeSessionSettings({ sessionId: id, permissionMode: "acceptEdits" });
      yield* run(client, id, "on Default after a change of the Permission Mode");
      return { sessionId: id, other };
    }),
  );
  const goneAfterTheFirstHost = yield* awaitGone(seen.at(-1)?.processes ?? []);
  yield* onHost((client) => run(client, sessionId, "on Default after the Host's restart"));
  const leftAfterStop = [...(yield* awaitGone(seen.at(-1)?.processes ?? [])), ...claudeProcesses()];
  return { seen, other, goneAfterTheFirstHost, leftAfterStop };
}, Effect.provide(NodeFileSystem.layer));

const onlyProcessOf = (turn: Seen | undefined) => {
  const [only, ...others] = turn?.processes ?? [];
  return others.length === 0 ? only : undefined;
};

const startedOnDefault = (turn: Seen | undefined) =>
  (turn?.processes ?? []).some(
    ({ command }) => command.includes("--resume") && /--model[= ]default(\s|$)/u.test(command),
  );

const checksOf = ({
  seen,
  other,
  goneAfterTheFirstHost,
  leftAfterStop,
}: Effect.Success<ReturnType<typeof journey>>): ReadonlyArray<Check> => {
  const [onDefault, onOther, backOnDefault, afterTheMode, afterTheRestart] = seen;
  const defaultModels = onDefault?.models ?? [];
  const runsDefault = (turn: Seen | undefined) =>
    turn !== undefined &&
    turn.models.length > 0 &&
    JSON.stringify(turn.models) === JSON.stringify(defaultModels);
  return [
    ["five Turns ran", seen.length === 5],
    [`the Turn on Default ran on a Model other than ${other}`, defaultModels.length > 0],
    [
      `the Turn on ${other} ran on ${other}`,
      (onOther?.models ?? []).length > 0 &&
        (onOther?.models ?? []).every((model) => model.includes(other)),
    ],
    ["the Turn on Default again ran on the first Turn's Model", runsDefault(backOnDefault)],
    [
      "the first three Turns ran on one process",
      isSameProcess(onlyProcessOf(onDefault), onlyProcessOf(onOther)) &&
        isSameProcess(onlyProcessOf(onOther), onlyProcessOf(backOnDefault)),
    ],
    [
      "after the change of the Permission Mode a new process resumed the conversation, handed `--model default`, and ran the first Turn's Model",
      onlyProcessOf(afterTheMode) !== undefined &&
        !isSameProcess(onlyProcessOf(afterTheMode), onlyProcessOf(backOnDefault)) &&
        startedOnDefault(afterTheMode) &&
        runsDefault(afterTheMode),
    ],
    [
      "no Claude Code process was left after the first Host stopped",
      goneAfterTheFirstHost.length === 0,
    ],
    [
      "after the Host's restart a new process resumed the conversation, handed `--model default`, and ran the first Turn's Model",
      onlyProcessOf(afterTheRestart) !== undefined &&
        !isSameProcess(onlyProcessOf(afterTheRestart), onlyProcessOf(afterTheMode)) &&
        startedOnDefault(afterTheRestart) &&
        runsDefault(afterTheRestart),
    ],
    ["no Claude Code process is left after the Host stopped", leftAfterStop.length === 0],
  ];
};

const program = Effect.gen(function* () {
  delete process.env["ANTHROPIC_MODEL"];
  yield* Console.log("Live check of the Model on Default, with the user's own settings…");
  const plansWritten = watchPlans();
  const result = yield* Effect.scoped(journey()).pipe(
    Effect.timeoutOrElse({
      duration: journeyLimit,
      orElse: () =>
        Effect.fail(
          new JourneyFailed({
            message: `The journey did not end within ${Duration.format(journeyLimit)}.`,
          }),
        ),
    }),
  );
  const checks = yield* report(
    `Default, ${result.other}, Default, then Default on a new process twice:`,
    checksOf(result),
  );
  for (const turn of result.seen) {
    yield* Console.log(`  ${turn.what}: ${JSON.stringify(turn)}`);
  }
  for (const left of result.leftAfterStop) {
    yield* Console.log(`  Left: ${described(left)}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);
