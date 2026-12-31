/**
 * A question of Claude Code's that waited for the user as the Host ended (#109): it stays open over the
 * next start, and its answer reaches Claude Code as a message in the conversation it asked in.
 */
import { followSession } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import type { HarnessReport, HostModule } from "@dm-bench/core/host";
import { OwnAnswer, PickedOptions, QuestionAnswers } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, WholeSession } from "@dm-bench/core/shapes";
import { killableHost } from "@dm-bench/core/test-killable-host";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Exit, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { join } from "node:path";

import { recordedMessages, replayRecording } from "./recordings.ts";
import type { Played } from "./replay/recorded.ts";
import { withAdapter, withoutTitles } from "./test-support/adapters.ts";
import { askingIn, askingLines, secondTurn } from "./test-support/asking-questions.ts";
import type { AskingTurn } from "./test-support/asking-questions.ts";
import { completingEach } from "./test-support/hand-overs.ts";
import {
  connect,
  hostOn,
  noting,
  playUntil,
  send,
  startSession,
  stopHostMovingClock,
  throwawayDataFolder,
  turnsEnded,
  untilStill,
  wholeOf,
} from "./test-support/next-message.ts";

const backgroundTurnStopped = "background-turn-stopped";
const conversation = "7a0f6c63-a163-418b-b649-53bf1c2144b2";

const teaAndCake = new QuestionAnswers({
  answers: [
    new PickedOptions({ labels: ["Tea"] }),
    new PickedOptions({ labels: ["Biscuits", "Cake"] }),
    new OwnAnswer({ text: "A tall glass" }),
  ],
});
const itsMessage = [
  "DM Bench was restarted before I could answer. Here is what I say to each question now.",
  "You asked: Which drink would you like?\nMy answer: Tea",
  "You asked: Which snacks would you like? You can pick more than one.\nMy answer: Biscuits, Cake",
  "You asked: Which cup would you like?\nMy answer: A tall glass",
].join("\n\n");

type Shown = Pick<WholeSession, "items" | "turns">;

type Until = (
  client: HostClient,
  sessionId: SessionId,
  until: (shown: Shown) => boolean,
) => Effect.Effect<unknown, unknown>;

const questionIn = ({ items }: Shown): SessionItem | undefined =>
  items.find(
    ({ content }) => content._tag === "HarnessRequest" && content.request._tag === "Question",
  );

const answerIn = (whole: Shown) => {
  const content = questionIn(whole)?.content;
  return content?._tag === "HarnessRequest" ? content.request.answer : undefined;
};

const waitsOnItsQuestion = (whole: Shown) => questionIn(whole)?.closing === null;

const endsOf = ({ turns }: Shown) => turns.map(({ end }) => end?.reason);

/** A Session whose first or second Turn waits on Claude Code's questions, on the Host of `client`. */
const waitingIn = Effect.fnUntraced(function* (turn: AskingTurn, client: HostClient, until: Until) {
  const [first = "", second = ""] = recordedMessages(secondTurn);
  const sessionId = yield* startSession(client, secondTurn);
  yield* send(client, sessionId, first);
  if (turn === "second") {
    yield* until(client, sessionId, turnsEnded(1));
    yield* send(client, sessionId, second);
  }
  yield* until(client, sessionId, waitsOnItsQuestion);
  return sessionId;
});

/** As `playUntil`, for a Host in a process of its own, whose time the test does not move. */
const untilInItsOwnTime: Until = (client, sessionId, until) =>
  followSession(client.OpenSession({ sessionId })).pipe(Stream.filter(until), Stream.runHead);

/** A Host the test stops by closing `run`, which the test's end closes where the test did not. */
const hostToStop = Effect.fnUntraced(function* (host: ReturnType<typeof hostOn>) {
  const run = yield* Scope.make();
  yield* Effect.addFinalizer(() => stopHostMovingClock(run));
  return { client: yield* connect(yield* Scope.provide(host, run)), run };
});

const leftBy = {
  "a kill": Effect.fnUntraced(function* (dataFolder: string, turn: AskingTurn) {
    const program = join(import.meta.dirname, `test-support/asking-in-the-${turn}-turn-host.ts`);
    const { client, kill } = yield* killableHost(dataFolder, undefined, { program });
    const sessionId = yield* waitingIn(turn, client, untilInItsOwnTime);
    yield* kill;
    // The killed Host ran on the real clock, the next one runs on the test's.
    yield* TestClock.setTime(yield* TestClock.withLive(Clock.currentTimeMillis));
    return sessionId;
  }),
  "a clean stop": Effect.fnUntraced(function* (dataFolder: string, turn: AskingTurn) {
    const { client, run } = yield* hostToStop(
      hostOn(dataFolder, askingIn(turn), {}, withoutTitles),
    );
    const sessionId = yield* waitingIn(turn, client, playUntil);
    yield* Scope.close(run, Exit.void);
    return sessionId;
  }),
};

describe("a question of Claude Code's", () => {
  it.effect.each([
    ["first", "a kill"],
    ["first", "a clean stop"],
    ["second", "a kill"],
    ["second", "a clean stop"],
  ] as const)(
    "of a Session's %s Turn stays open over %s, and Claude Code reads its answer once, in the conversation it resumes",
    ([turn, end]) =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const sessionId = yield* leftBy[end](dataFolder, turn);
        const cut =
          turn === "first" ? (["hostStopped"] as const) : (["completed", "hostStopped"] as const);

        const { sdk, started } = noting(secondTurn);
        const claude = completingEach(sdk);
        const client = yield* connect(yield* hostOn(dataFolder, claude.sdk, {}, withoutTitles));
        yield* TestClock.adjust("1 minute");
        const atTheStart = yield* wholeOf(client, sessionId);
        const [startedBefore, readBefore] = [[...started], [...claude.read]];
        const question = questionIn(atTheStart) ?? assert.fail("The question is gone.");
        yield* client.AnswerRequest({ sessionId, itemId: question.id, answer: teaAndCake });
        yield* untilStill(client, sessionId, () => claude.read.length > 0);
        yield* playUntil(client, sessionId, turnsEnded(cut.length + 1));
        yield* TestClock.adjust("1 minute");
        const answered = yield* wholeOf(client, sessionId);

        assert.isTrue(waitsOnItsQuestion(atTheStart));
        assert.deepStrictEqual(endsOf(atTheStart), [...cut]);
        assert.deepStrictEqual([startedBefore, readBefore], [[], []]);
        assert.strictEqual(questionIn(answered)?.closing, "completed");
        assert.deepStrictEqual(answerIn(answered), teaAndCake);
        assert.deepStrictEqual(endsOf(answered), [...cut, "completed"]);
        assert.deepStrictEqual(
          started.map(({ resume }) => resume),
          [conversation],
        );
        assert.deepStrictEqual(claude.read, [itsMessage]);
      }),
    { timeout: 60_000 },
  );
});

/** The recording, whose subagent asks Claude Code's three questions right before the interrupt. */
const subagentAsking = (lines: ReadonlyArray<Played>): ReadonlyArray<Played> => {
  const at = lines.findIndex((line) => "call" in line && line.call === "interrupt");
  const interrupt = lines[at];
  const [task] = lines.flatMap((line) =>
    "out" in line && line.out.type === "system" && line.out.subtype === "task_started"
      ? [line.out]
      : [],
  );
  if (interrupt === undefined || !("call" in interrupt) || task?.tool_use_id === undefined) {
    return lines;
  }
  const asking = askingLines(interrupt.t, {
    agentID: task.task_id,
    conversation: task.session_id,
    parent: task.tool_use_id,
  });
  return [...lines.slice(0, at), ...asking, ...lines.slice(at)];
};

/** Notes how each request and Background Task the Harness Adapter reports closed is closed. */
const notingWhatCloses = () => {
  const closed = new Array<string>();
  const note = (report: HarnessReport) => {
    if (
      report._tag === "ItemReported" &&
      report.closing !== null &&
      (report.content._tag === "HarnessRequest" || report.content._tag === "BackgroundTask")
    ) {
      closed.push(`${report.content._tag} ${report.closing}`);
    }
  };
  const change = (module: HostModule) =>
    withAdapter(withoutTitles(module), (adapter) => ({
      ...adapter,
      runTurn: (start, inputs) => {
        const stream = adapter.runTurn(start, inputs);
        return {
          ...stream,
          reports: Stream.tap(stream.reports, (report) => Effect.sync(() => note(report))),
        };
      },
    }));
  return { change, closed };
};

const taskOfTheQuestion = (whole: WholeSession) =>
  whole.items.find(
    ({ content }) =>
      content._tag === "BackgroundTask" &&
      content.toolCall !== null &&
      content.toolCall === questionIn(whole)?.subagent?.id,
  );

describe("a question of a subagent in the background, while its Turn runs", () => {
  const asked = Effect.fnUntraced(function* (dataFolder: string) {
    const { change, closed } = notingWhatCloses();
    const claude = replayRecording(backgroundTurnStopped, {
      edit: (lines, query) => (query === 0 ? subagentAsking(lines) : lines),
    });
    const { client, run } = yield* hostToStop(hostOn(dataFolder, claude, {}, change));
    const sessionId = yield* startSession(client, backgroundTurnStopped);
    yield* send(client, sessionId, recordedMessages(backgroundTurnStopped)[0] ?? "");
    const waiting = yield* playUntil(client, sessionId, waitsOnItsQuestion);
    return { client, closed, sessionId, stopHost: stopHostMovingClock(run), waiting };
  });
  it.effect(
    "stays open over a clean stop, at which Claude Code gives it up and stops the subagent's task",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { closed, sessionId, stopHost, waiting } = yield* asked(dataFolder);
        yield* stopHost;
        const client = yield* connect(
          yield* hostOn(dataFolder, replayRecording(backgroundTurnStopped), {}, withoutTitles),
        );
        const whole = yield* wholeOf(client, sessionId);

        assert.isNull(taskOfTheQuestion(waiting)?.closing);
        assert.sameMembers(closed, ["HarnessRequest interrupted", "BackgroundTask interrupted"]);
        assert.isTrue(waitsOnItsQuestion(whole));
        assert.isNull(answerIn(whole));
        assert.strictEqual(taskOfTheQuestion(whole)?.closing, "cancelled");
        assert.deepStrictEqual(endsOf(whole), ["hostStopped"]);
      }),
  );

  it.effect("is closed with that task where the user stops the Turn", () =>
    Effect.gen(function* () {
      const { client, sessionId } = yield* asked(yield* throwawayDataFolder);
      yield* client.StopTurn({ sessionId });
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.strictEqual(questionIn(whole)?.closing, "interrupted");
      assert.isNull(answerIn(whole));
      assert.strictEqual(taskOfTheQuestion(whole)?.closing, "interrupted");
      assert.deepStrictEqual(endsOf(whole), ["interrupted"]);
    }),
  );
});
