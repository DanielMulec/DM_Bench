import { assert, describe, it } from "@effect/vitest";
import { Effect, Logger, Queue, Stream } from "effect";
import { randomUUID } from "node:crypto";

import type { HostClient } from "./client/connection.ts";
import { Approve, SessionItemId } from "./shapes.ts";
import type { RefusedFor, SessionId, WholeSession } from "./shapes.ts";
import { inDatabase } from "./test-support/client-requests.ts";
import {
  hostOfItsOwn,
  hostWith,
  connect,
  latePlanRequestId,
  newSession,
  planRequestId,
  presentsAPlan,
  presentsAPlanTakenLate,
  send,
  throwawayDataFolder,
  untilEnded,
  untilSeen,
  untilTurns,
  warmAdapterFixture,
  wholeOf,
  worksOn,
} from "./test-support/warm-streams.ts";

const logged: Array<string> = [];
const keepLogged = Logger.make(({ message }) => {
  const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
  logged.push(parts.map((part) => JSON.stringify(part)).join(" "));
});
const keepingTheLog = Logger.layer([keepLogged], { mergeWithExisting: true });

const settingsRevisionOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? head.value.revision : -1)),
  );

const turnRuns = (whole: WholeSession) => whole.turns.some((turn) => turn.end === null);

const until = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (holds(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to the state awaited.");
});

const refusalOf = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.map(
    Effect.flip(client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text })),
    (refused): { readonly reason: string; readonly refusedFor: RefusedFor | undefined } =>
      refused._tag === "SendRefused"
        ? { reason: refused.reason, refusedFor: refused.refusedFor }
        : { reason: refused._tag, refusedFor: undefined },
  );

describe("the Permission Mode a running Turn runs in, at the Host's connection", () => {
  it.effect(
    "after a plan approved in a Permission Mode picked during its Turn, a message in that mode is taken into the Turn, the mode picked back is refused with the revision of the settings and the Session Record's change it was compared with, and a Turn the Harness then starts runs in the approved mode",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlan);
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === planRequestId && item.closing === null),
        );

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* client.AnswerRequest({ sessionId, itemId: planRequestId, answer: new Approve({}) });
        const approved = yield* until(
          client,
          sessionId,
          (whole) =>
            whole.turns[0]?.permissionMode === "askForApproval" &&
            whole.items.some((item) => item.id === planRequestId && item.closing !== null),
        );
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "fullAccess" });
        const onFullAccess = yield* settingsRevisionOf(client, sessionId);
        const pickedBack = yield* refusalOf(client, sessionId, "Into the Turn, under Full access.");
        const afterRefusal = (yield* wholeOf(client, sessionId)).session.newestChange;
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const pickedBackAgain = yield* settingsRevisionOf(client, sessionId);
        const taken = yield* send(client, sessionId, "Into the Turn, asking first.");
        const first = yield* untilEnded(client, sessionId, 1);
        yield* Queue.offer(fixture.control, "startsATurn");
        yield* untilTurns(client, sessionId, 2);
        const whole = yield* wholeOf(client, sessionId);

        assert.isTrue(turnRuns(approved));
        const refusedFor = pickedBack.refusedFor;
        const [revision, recordChange] =
          refusedFor?._tag === "TurnInAnotherMode"
            ? [refusedFor.settingsRevision, refusedFor.recordChange]
            : [-1, -1];
        assert.deepStrictEqual<unknown>(pickedBack, {
          reason: "permissionModeChanged",
          refusedFor: {
            _tag: "TurnInAnotherMode",
            turnId: approved.turns[0]?.id,
            settingsRevision: revision,
            recordChange,
          },
        });
        assert.isAtLeast(revision, onFullAccess);
        assert.isBelow(revision, pickedBackAgain);
        assert.isAtLeast(recordChange, approved.session.newestChange);
        assert.isAtMost(recordChange, afterRefusal);
        assert.strictEqual(
          first.items.find((item) => item.id === taken)?.turnId,
          first.turns[0]?.id,
        );
        assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
        assert.strictEqual(whole.turns[1]?.permissionMode, "askForApproval");
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a message after the Turn ended with its stream, while another Permission Mode was picked, starts a new Turn in that mode",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        const running = yield* wholeOf(client, sessionId);

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* Queue.offer(fixture.control, "ends");
        const ended = yield* untilEnded(client, sessionId, 1);
        const itemId = yield* send(client, sessionId, "After the end.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isTrue(turnRuns(running));
        assert.strictEqual(ended.turns[0]?.end?.reason, "failed");
        assert.strictEqual(
          whole.items.find((item) => item.id === itemId)?.turnId,
          whole.turns[1]?.id,
        );
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.permissionMode),
          ["fullAccess", "askForApproval"],
        );
        assert.strictEqual(fixture.seen.opened, 2);
      }),
  );

  it.effect(
    "a report that the Harness took a Permission Mode, late for an ended Turn or for the Turn after it, changes neither Turn's mode",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, worksOn);
        yield* until(client, sessionId, turnRuns);

        yield* Queue.offerAll(fixture.control, [
          "endsItsTurn",
          "takesAskForApproval",
          "startsATurn",
        ]);
        yield* until(client, sessionId, (whole) => whole.turns.length === 2 && turnRuns(whole));
        yield* Queue.offerAll(fixture.control, ["takesAskForApproval", "endsItsTurn"]);
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.permissionMode),
          ["fullAccess", "fullAccess"],
        );
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a report that the Harness took the mode of a plan approved in the running Turn, once the user stopped that Turn and before it ended, leaves its mode not known",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlanTakenLate);
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing === null),
        );
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* client.AnswerRequest({
          sessionId,
          itemId: latePlanRequestId,
          answer: new Approve({}),
        });
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing !== null),
        );

        fixture.holdTheStop();
        yield* client.StopTurn({ sessionId });
        yield* untilSeen(client, () => fixture.seen.inputs.includes("StopTurn"));
        yield* Queue.offerAll(fixture.control, ["takesAskForApproval", "stopEnds"]);
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.strictEqual(whole.turns[0]?.end?.reason, "interrupted");
        assert.isNull(whole.turns[0]?.permissionMode);
      }),
  );

  it.effect(
    "a report that the Harness took the mode of a plan approved in the Turn before, late for a Turn the Harness started in a mode not known, leaves that Turn's mode not known",
    () =>
      Effect.gen(function* () {
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlanTakenLate);
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing === null),
        );

        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* client.AnswerRequest({
          sessionId,
          itemId: latePlanRequestId,
          answer: new Approve({}),
        });
        const approved = yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing !== null),
        );
        yield* Queue.offerAll(fixture.control, ["endsItsTurn", "startsATurn"]);
        yield* until(client, sessionId, (whole) => whole.turns.length === 2 && turnRuns(whole));
        yield* Queue.offerAll(fixture.control, ["takesAskForApproval", "endsItsTurn"]);
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.isNull(approved.turns[0]?.permissionMode);
        assert.isNotNull(whole.turns[1]?.harnessStarted ?? null);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.permissionMode),
          [null, null],
        );
        assert.strictEqual(fixture.seen.opened, 1);
      }),
  );

  it.effect(
    "a report that the Harness took a plan's mode, not saved, leaves the mode not known, also as the Turn's end is saved after it",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const fixture = warmAdapterFixture();
        const { client } = yield* hostOfItsOwn(fixture, dataFolder);
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlanTakenLate);
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing === null),
        );
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        yield* client.AnswerRequest({
          sessionId,
          itemId: latePlanRequestId,
          answer: new Approve({}),
        });
        const approved = yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === latePlanRequestId && item.closing !== null),
        );
        inDatabase(dataFolder, (db) =>
          db.exec(`CREATE TRIGGER no_mode_while_it_runs BEFORE UPDATE ON turns
                   WHEN NEW.permission_mode IS NOT NULL AND NEW.ended_at IS NULL
                   BEGIN SELECT RAISE(ABORT, 'No running Turn takes a mode.'); END`),
        );

        yield* Queue.offer(fixture.control, "takesAskForApproval");
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.isTrue(turnRuns(approved));
        assert.isNull(approved.turns[0]?.permissionMode);
        assert.strictEqual(whole.turns[0]?.end?.reason, "failed");
        assert.isNull(whole.turns[0]?.permissionMode);
      }),
  );

  it.effect(
    "a plan approved in the Permission Mode its Turn runs in keeps the Turn's mode, and the Harness's report that it took the mode is not passed over",
    () =>
      Effect.gen(function* () {
        logged.length = 0;
        const fixture = warmAdapterFixture();
        const client = yield* connect(yield* hostWith(fixture));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, presentsAPlan);
        yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === planRequestId && item.closing === null),
        );

        yield* client.AnswerRequest({ sessionId, itemId: planRequestId, answer: new Approve({}) });
        const approved = yield* until(client, sessionId, (whole) =>
          whole.items.some((item) => item.id === planRequestId && item.closing !== null),
        );
        yield* Queue.offer(fixture.control, "endsItsTurn");
        const whole = yield* untilEnded(client, sessionId, 1);

        assert.isTrue(turnRuns(approved));
        assert.strictEqual(approved.turns[0]?.permissionMode, "fullAccess");
        assert.strictEqual(whole.turns[0]?.permissionMode, "fullAccess");
        assert.isFalse(logged.some((line) => line.includes("passed over")));
      }).pipe(Effect.provide(keepingTheLog)),
  );
});
