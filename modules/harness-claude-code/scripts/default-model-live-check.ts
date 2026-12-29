/**
 * The live check of the Model on Default (#88) against the real Claude Code with the user's own settings:
 * run by hand on a Mac where Claude Code is signed in, and in no hook and not in `pnpm check`.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { modelOption, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionUpdate, SettingsChange } from "@dm-bench/core/shapes";
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Console, Effect, FileSystem, Queue, Redacted, Stream } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import { agentSdk, claudeCodeAdapter } from "../src/host.ts";
import { heldOf } from "./held.ts";
import { awaitStartUp } from "./journey-steps.ts";
import { tellWhatToRemove, watchPlans } from "./journey.ts";
import type { Check } from "./live-checks/check.ts";
import { passedOrFailed, report } from "./live-checks/report.ts";
import { awaitGone, claudeProcesses, isClaudeCodeItself, pidOf } from "./processes.ts";

const otherModel = "sonnet";

/** One Turn of the journey: what it is sent with, and what was set before it. */
interface Step {
  readonly what: string;
  readonly picks?: SettingsChange["picks"];
  readonly modeToAcceptEdits?: boolean;
  readonly hostRestarted?: boolean;
}

const steps: ReadonlyArray<Step> = [
  { what: "on Default" },
  { what: `on ${otherModel}`, picks: { [modelOption]: otherModel } },
  { what: "on Default again", picks: { [modelOption]: null } },
  { what: "on Default after a change of the Permission Mode", modeToAcceptEdits: true },
  { what: "on Default after the Host's restart", hostRestarted: true },
];

/** What the journey saw of one Turn. */
interface Seen {
  readonly what: string;
  /** The Models Claude Code names in the Turn's usage. */
  readonly models: ReadonlyArray<string>;
  /** Claude Code itself once the Turn had ended, each as `claudeProcesses` describes it. */
  readonly processes: ReadonlyArray<string>;
}

const claudeItself = () =>
  claudeProcesses().filter(
    (entry) => isClaudeCodeItself(entry) && entry.includes(" --permission-mode="),
  );

const turnOn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  text: string,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  const updates: Array<SessionUpdate> = [];
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const settled = () => [...heldOf(updates).turns.values()];
  while (updates.length === 0) {
    updates.push(yield* Queue.take(received));
  }
  const before = settled().length;
  yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
  yield* Effect.gen(function* () {
    while (!(settled().length > before && settled().every((turn) => turn.end !== null))) {
      updates.push(yield* Queue.take(received));
    }
  }).pipe(Effect.timeout("3 minutes"));
  return settled().at(-1)?.usage?.models ?? [];
}, Effect.scoped);

const journey = Effect.fn("defaultModelJourney")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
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
  const run = (client: HostClient, sessionId: SessionId, step: Step, place: number) =>
    Effect.gen(function* () {
      yield* client.ChangeSessionSettings({
        sessionId,
        ...(step.picks === undefined ? null : { picks: step.picks }),
        ...(step.modeToAcceptEdits === true ? { permissionMode: "acceptEdits" } : null),
      });
      const models = yield* turnOn(client, sessionId, `Reply with the single word ${place + 1}.`);
      seen.push({ what: step.what, models, processes: claudeItself() });
    });
  const [beforeRestart, afterRestart] = [
    steps.filter((step) => step.hostRestarted !== true),
    steps.filter((step) => step.hostRestarted === true),
  ];
  const sessionId = yield* onHost((client) =>
    Effect.gen(function* () {
      yield* client.ChangeBenchSettings({ projectTrust: false });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const { id } = yield* client.StartSession({ projectId: project.id });
      yield* awaitStartUp(client, id);
      yield* client.ChangeSessionSettings({ sessionId: id, permissionMode: "askForApproval" });
      for (const [place, step] of beforeRestart.entries()) {
        yield* run(client, id, step, place);
      }
      return id;
    }),
  );
  const goneAfterTheFirstHost = yield* awaitGone(seen.at(-1)?.processes ?? []);
  yield* onHost((client) =>
    Effect.forEach(afterRestart.entries(), ([place, step]) =>
      run(client, sessionId, step, beforeRestart.length + place),
    ),
  );
  const leftAfterStop = [...(yield* awaitGone(seen.at(-1)?.processes ?? [])), ...claudeProcesses()];
  return { seen, goneAfterTheFirstHost, leftAfterStop };
}, Effect.provide(NodeFileSystem.layer));

const pidsOf = (processes: ReadonlyArray<string>) =>
  processes.flatMap((entry) => pidOf(entry) ?? []);

const pid = (turn: Seen | undefined) => {
  const pids = pidsOf(turn?.processes ?? []);
  return pids.length === 1 ? pids[0] : undefined;
};

const startedOnDefault = (turn: Seen | undefined) =>
  (turn?.processes ?? []).some(
    (entry) => entry.includes("--resume") && /--model[= ]default(\s|$)/u.test(entry),
  );

const checksOf = ({
  seen,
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
    [
      `the Turn on Default ran on a Model other than ${otherModel}`,
      defaultModels.length > 0 && defaultModels.every((model) => !model.includes(otherModel)),
    ],
    [
      `the Turn on ${otherModel} ran on ${otherModel}`,
      (onOther?.models ?? []).length > 0 &&
        (onOther?.models ?? []).every((model) => model.includes(otherModel)),
    ],
    ["the Turn on Default again ran on the first Turn's Model", runsDefault(backOnDefault)],
    [
      "the first three Turns ran on one process",
      pid(onDefault) !== undefined &&
        pid(onDefault) === pid(onOther) &&
        pid(onOther) === pid(backOnDefault),
    ],
    [
      "after the change of the Permission Mode a new process resumed the conversation, handed `--model default`, and ran the first Turn's Model",
      pid(afterTheMode) !== undefined &&
        pid(afterTheMode) !== pid(backOnDefault) &&
        startedOnDefault(afterTheMode) &&
        runsDefault(afterTheMode),
    ],
    [
      "no Claude Code process was left after the first Host stopped",
      goneAfterTheFirstHost.length === 0,
    ],
    [
      "after the Host's restart a new process resumed the conversation, handed `--model default`, and ran the first Turn's Model",
      pid(afterTheRestart) !== undefined &&
        pid(afterTheRestart) !== pid(afterTheMode) &&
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
  const result = yield* Effect.scoped(journey());
  const checks = yield* report(
    `Default, ${otherModel}, Default, then Default on a new process twice:`,
    checksOf(result),
  );
  for (const turn of result.seen) {
    yield* Console.log(`  ${turn.what}: ${JSON.stringify(turn)}`);
  }
  for (const left of result.leftAfterStop) {
    yield* Console.log(`  Left: ${left}`);
  }
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
  yield* passedOrFailed(checks);
});

NodeRuntime.runMain(program);
