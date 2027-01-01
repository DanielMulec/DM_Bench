import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";

import type { HarnessReport } from "../harness-contract.ts";
import { inDatabase } from "./client-requests.ts";
import { hostNow, leaveRunning, openRequestsIn } from "./cut-turns.ts";
import { adapterWith } from "./queues.ts";
import {
  asksInItsTurn,
  asksTwoQuestions,
  otherQuestionId,
  questionId,
  throwawayDataFolder,
  turnRequestId,
  untilSeen,
  warmAdapterFixture,
} from "./warm-streams.ts";

const opensARequest = (report: HarnessReport) =>
  report._tag === "ItemReported" && report.content._tag === "HarnessRequest";

/** The stand-in, whose Harness Requests come only once the test lets them. */
const askingLate = () => {
  const fixture = warmAdapterFixture();
  const { runTurn } = fixture.module.harnessAdapter();
  const gate = Deferred.makeUnsafe<void>();
  const { module } = adapterWith(fixture, {
    runTurn: (start, inputs) => {
      const turn = runTurn(start, inputs);
      const reports = turn.reports.pipe(
        Stream.tap((report) => (opensARequest(report) ? Deferred.await(gate) : Effect.void)),
      );
      return { ...turn, reports };
    },
  });
  return { module, letItAsk: Deferred.succeed(gate, undefined) };
};

const confirmedMessages = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT 1 FROM message_hand_overs WHERE confirmed_at IS NOT NULL").all(),
  ).length;

describe("a Turn left running", () => {
  for (const [text, asked] of [
    [asksInItsTurn, [turnRequestId]],
    [asksTwoQuestions, [questionId, otherQuestionId]],
  ] as const) {
    it.effect(`has its Harness Requests saved, also where they come late: ${text}`, () =>
      Effect.gen(function* () {
        const { letItAsk, module } = askingLate();
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostNow({ module }, dataFolder);
        const leaving = yield* leaveRunning(client, dataFolder, text).pipe(
          Effect.map((sessionId) => openRequestsIn(dataFolder, sessionId)),
          Effect.forkChild,
        );
        yield* untilSeen(client, () => confirmedMessages(dataFolder) === 2);
        yield* Effect.repeat(client.DescribeHost(), { times: 20 });
        const leftBeforeItAsked = leaving.pollUnsafe() !== undefined;
        yield* letItAsk;

        assert.deepStrictEqual(yield* Fiber.join(leaving), [...asked]);
        assert.isFalse(leftBeforeItAsked);
      }),
    );
  }
});
