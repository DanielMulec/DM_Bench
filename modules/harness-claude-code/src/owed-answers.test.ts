/**
 * How often an answer to a Harness Request reaches Claude Code: what the Agent SDK's callback for its
 * asks is answered below the Harness Adapter (#102).
 */
import type { HostClient } from "@dm-bench/core/client";
import type { HostModule } from "@dm-bench/core/host";
import { Allow, ClientRequestId, Deny } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, WholeSession } from "@dm-bench/core/shapes";
import { killableHost } from "@dm-bench/core/test-killable-host";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { recordedMessages, replayRecording } from "./recordings.ts";
import { withAdapter, withoutTitles } from "./test-support/adapters.ts";
import {
  connect,
  hostOn,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
  untilStill,
  wholeOf,
} from "./test-support/next-message.ts";
import { answersToClaudeCode, notingAnswers } from "./test-support/noted-asks.ts";

const permissionAllowed = "permission-allowed";
const permissionDenied = "permission-denied";
const permissionStopped = "permission-stopped";

const requestIn = (whole: WholeSession): SessionItem | undefined =>
  whole.items.find(({ content }) => content._tag === "HarnessRequest");

const requestOpen = (whole: WholeSession) => requestIn(whole)?.closing === null;

const isOpenRequest = ({ closing, content }: SessionItem) =>
  content._tag === "HarnessRequest" && closing === null;

const openRequestsIn = ({ items }: WholeSession) => items.filter(isOpenRequest).length;

const answerIn = (whole: WholeSession) => {
  const content = requestIn(whole)?.content;
  return content?._tag === "HarnessRequest" ? content.request.answer : undefined;
};

const saysUnconfirmed = (whole: WholeSession) =>
  whole.items.some(({ content }) => content._tag === "AnswerUnconfirmed");

const denying = (sessionId: SessionId, whole: WholeSession) => ({
  requestId: ClientRequestId.make(randomUUID()),
  sessionId,
  itemId: requestIn(whole)?.id ?? assert.fail("Claude Code asked for nothing."),
  answer: new Deny({ words: null }),
});

const untilAsked = Effect.fnUntraced(function* (client: HostClient, recording: string) {
  const sessionId = yield* startSession(client, recording);
  const [message = ""] = recordedMessages(recording);
  yield* send(client, sessionId, message);
  return { sessionId, asked: yield* playUntil(client, sessionId, requestOpen) };
});

/** As `untilAsked`, of a Host in a process of its own, whose time the test does not move. */
const untilAskedInItsOwnTime = Effect.fnUntraced(function* (client: HostClient, recording: string) {
  const sessionId = yield* startSession(client, recording);
  const [message = ""] = recordedMessages(recording);
  yield* send(client, sessionId, message);
  let asked = yield* wholeOf(client, sessionId);
  while (!requestOpen(asked)) {
    yield* Effect.sleep("20 millis");
    asked = yield* wholeOf(client, sessionId);
  }
  return { sessionId, asked };
});

/** The Harness Adapter with each input it is given noted. */
const notingInputs =
  (inputs: Array<string>) =>
  (module: HostModule): HostModule =>
    withAdapter(module, (adapter) => ({
      ...adapter,
      runTurn: (start, given) =>
        adapter.runTurn(
          start,
          Stream.tap(given, ({ _tag }) => Effect.sync(() => void inputs.push(_tag))),
        ),
    }));

/** The Harness Adapter with its word that a request closed held on its way to the Host until `goesOn`. */
const holdingTheClosing =
  (goesOn: Deferred.Deferred<void>) =>
  (module: HostModule): HostModule =>
    withAdapter(module, (adapter) => ({
      ...adapter,
      runTurn: (start, given) => {
        const stream = adapter.runTurn(start, given);
        const reports = Stream.mapEffect(stream.reports, (report) =>
          report._tag === "ItemReported" &&
          report.content._tag === "HarnessRequest" &&
          report.closing !== null
            ? Effect.as(Deferred.await(goesOn), report)
            : Effect.succeed(report),
        );
        return { ...stream, reports };
      },
    }));

describe("an answer on its way to Claude Code", { timeout: 30_000 }, () => {
  it.effect("reaches it once, and is confirmed", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const { sdk } = notingAnswers(replayRecording(permissionDenied), dataFolder);
      const client = yield* connect(yield* hostOn(dataFolder, sdk, {}, withoutTitles));
      const { asked, sessionId } = yield* untilAsked(client, permissionDenied);
      const before = answersToClaudeCode(dataFolder);

      yield* client.AnswerRequest(denying(sessionId, asked));
      const whole = yield* playUntil(client, sessionId, turnsEnded(1));

      assert.deepStrictEqual(before, []);
      assert.deepStrictEqual(answersToClaudeCode(dataFolder), ["deny"]);
      assert.deepStrictEqual(answerIn(whole), new Deny({ words: null }));
      assert.isFalse(saysUnconfirmed(whole));
    }),
  );

  it.effect(
    "never reaches it where the Host is killed between the answer's save and its delivery, neither at the next start nor as the answer to what a later Claude Code asks",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const program = join(import.meta.dirname, "test-support", "killable-host.ts");
        const { client, holdTheListOf, kill, untilTheListStandsStill } = yield* killableHost(
          dataFolder,
          "theStreamAsked",
          { program },
        );
        yield* client.ChangeBenchSettings({ continueCutTurns: false });
        const { asked, sessionId } = yield* TestClock.withLive(
          untilAskedInItsOwnTime(client, permissionDenied),
        );
        yield* holdTheListOf(sessionId);
        const answer = denying(sessionId, asked);
        yield* client.AnswerRequest(answer);
        yield* untilTheListStandsStill;
        yield* kill;

        const inputs = new Array<string>();
        const later = yield* throwawayDataFolder;
        const { conversationId } = asked.turns[0]?.conversation ?? assert.fail("No Turn asked.");
        const resuming = replayRecording(permissionAllowed, {
          startedWith: (start) => ({ ...start, resume: conversationId }),
        });
        const { sdk } = notingAnswers(resuming, later);
        const again = yield* connect(
          yield* hostOn(dataFolder, sdk, {}, (module) =>
            notingInputs(inputs)(withoutTitles(module)),
          ),
        );
        const repeated = yield* Effect.exit(again.AnswerRequest(answer));
        yield* TestClock.adjust("1 minute");
        const whole = yield* wholeOf(again, sessionId);

        const [message = ""] = recordedMessages(permissionAllowed);
        yield* send(again, sessionId, message);
        const askedAgain = yield* playUntil(again, sessionId, (now) => openRequestsIn(now) === 1);
        yield* again.AnswerRequest(answer);
        const stillAsked = yield* wholeOf(again, sessionId);
        const reachedIt = { inputs: [...inputs], answers: answersToClaudeCode(later) };
        const asksNow = askedAgain.items.find(isOpenRequest)?.id;
        yield* again.AnswerRequest({
          requestId: ClientRequestId.make(randomUUID()),
          sessionId,
          itemId: asksNow ?? assert.fail("The later Claude Code asked for nothing."),
          answer: new Allow({}),
        });
        yield* playUntil(again, sessionId, turnsEnded(2));

        assert.notStrictEqual(asksNow, answer.itemId);
        assert.deepStrictEqual(reachedIt, { inputs: [], answers: [] });
        assert.strictEqual(openRequestsIn(stillAsked), 1);
        assert.deepStrictEqual(inputs, ["AnswerRequest"]);
        assert.deepStrictEqual(answersToClaudeCode(later), ["allow"]);
        assert.deepStrictEqual(answersToClaudeCode(dataFolder), []);
        assert.isTrue(Exit.isSuccess(repeated));
        assert.strictEqual(requestIn(whole)?.closing, "completed");
        assert.deepStrictEqual(answerIn(whole), answer.answer);
        assert.strictEqual(whole.turns[0]?.end?.reason, "hostStopped");
      }),
  );

  it.effect(
    "that Claude Code no longer waits for does not reach it, stays the answer, and the Session says that it was not confirmed",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const goesOn = yield* Deferred.make<void>();
        const inputs = new Array<string>();
        const { giveUpItsAsks, sdk } = notingAnswers(
          replayRecording(permissionStopped),
          dataFolder,
        );
        const client = yield* connect(
          yield* hostOn(dataFolder, sdk, {}, (module) =>
            holdingTheClosing(goesOn)(notingInputs(inputs)(withoutTitles(module))),
          ),
        );
        const { asked, sessionId } = yield* untilAsked(client, permissionStopped);
        giveUpItsAsks();
        yield* untilStill(client, sessionId, () => answersToClaudeCode(dataFolder).length === 1);

        const answer = denying(sessionId, asked);
        yield* client.AnswerRequest(answer);
        yield* untilStill(client, sessionId, () => inputs.includes("AnswerRequest"));
        yield* Deferred.succeed(goesOn, undefined);
        const whole = yield* untilStill(client, sessionId, saysUnconfirmed);
        const inputsByThen = [...inputs];
        yield* client.StopTurn({ sessionId });
        yield* playUntil(client, sessionId, turnsEnded(1));

        assert.deepStrictEqual(answerIn(whole), answer.answer);
        assert.strictEqual(requestIn(whole)?.closing, "completed");
        assert.isNull(whole.turns[0]?.end ?? null);
        assert.deepStrictEqual(answersToClaudeCode(dataFolder), ["deny"]);
        assert.deepStrictEqual(inputsByThen, ["AnswerRequest"]);
      }),
  );
});
