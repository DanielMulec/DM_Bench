import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";

import type { HostClient } from "../client/connection.ts";
import type { HarnessReport } from "../harness-contract.ts";
import { SessionId } from "../shapes.ts";
import type { SessionItemId } from "../shapes.ts";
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

const isRequest = (report: HarnessReport) =>
  report._tag === "ItemReported" && report.content._tag === "HarnessRequest";

/** The stand-in, each of whose Harness Requests comes only once the test lets that one come. */
const askingWhenLet = (requests: ReadonlyArray<SessionItemId>) => {
  const fixture = warmAdapterFixture();
  const { runTurn } = fixture.module.harnessAdapter();
  const gates = new Map(requests.map((id) => [id, Deferred.makeUnsafe<void>()]));
  const gateOf = (id: SessionItemId) => gates.get(id) ?? assert.fail(`${id} has no gate.`);
  const { module } = adapterWith(fixture, {
    runTurn: (start, inputs) => {
      const turn = runTurn(start, inputs);
      const reports = turn.reports.pipe(
        Stream.tap((report) =>
          report._tag === "ItemReported" && isRequest(report)
            ? Deferred.await(gateOf(report.id))
            : Effect.void,
        ),
      );
      return { ...turn, reports };
    },
  });
  return { module, letCome: (id: SessionItemId) => Deferred.succeed(gateOf(id), undefined) };
};

/** The Client, and how often its `untilSeen` has looked in vain: it asks the Host after each such look. */
const countingVainLooks = (client: HostClient) => {
  let looks = 0;
  const DescribeHost: HostClient["DescribeHost"] = (...asked) =>
    Effect.suspend(() => {
      looks += 1;
      return client.DescribeHost(...asked);
    });
  return { counted: { ...client, DescribeHost }, vainLooks: () => looks };
};

const sessionsOfConfirmedMessages = (dataFolder: string) =>
  inDatabase(dataFolder, (db) =>
    db.prepare("SELECT session_id FROM message_hand_overs WHERE confirmed_at IS NOT NULL").all(),
  ).map((row) => SessionId.make(String(row["session_id"])));

describe("leaving a Turn running", () => {
  for (const [text, requests] of [
    [asksInItsTurn, [turnRequestId]],
    [asksTwoQuestions, [questionId, otherQuestionId]],
  ] as const) {
    it.effect(`waits until each of its Harness Requests is saved: ${text}`, () =>
      Effect.gen(function* () {
        const { letCome, module } = askingWhenLet(requests);
        const dataFolder = yield* throwawayDataFolder;
        const { client } = yield* hostNow({ module }, dataFolder);
        const { counted, vainLooks } = countingVainLooks(client);
        const leaving = yield* leaveRunning(counted, dataFolder, text).pipe(
          Effect.map((sessionId) => openRequestsIn(dataFolder, sessionId)),
          Effect.forkChild,
        );
        yield* untilSeen(client, () => sessionsOfConfirmedMessages(dataFolder).length === 2);
        const [sessionId = assert.fail("No message.")] = sessionsOfConfirmedMessages(dataFolder);

        for (const [saved, id] of requests.entries()) {
          yield* untilSeen(client, () => openRequestsIn(dataFolder, sessionId).length === saved);
          // The first vain look from here on may have begun before; the second began after.
          const before = vainLooks();
          yield* untilSeen(client, () => vainLooks() >= before + 2);
          assert.isUndefined(leaving.pollUnsafe());
          yield* letCome(id);
        }

        assert.deepStrictEqual(yield* Fiber.join(leaving), [...requests]);
      }),
    );
  }
});
