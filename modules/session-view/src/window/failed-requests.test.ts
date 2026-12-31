import { text } from "@dm-bench/core/texts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  QueuedMessageId,
  SessionItemId,
  SessionSettings,
  TurnEnd,
  TurnId,
} from "@dm-bench/core/shapes";
import type { PermissionMode, SendRefusal, RefusedFor } from "@dm-bench/core/shapes";

import { failedRequestText, stillHolds } from "./failed-requests.ts";
import type { FailedRequest, RefusalGrounds } from "./failed-requests.ts";

const turn = TurnId.make("turn-1");
const nextTurn = TurnId.make("turn-2");
const [task, otherTask] = [SessionItemId.make("task-1"), SessionItemId.make("task-2")];
const ended = new TurnEnd({ at: DateTime.makeUnsafe(9000), reason: "completed", message: null });

const queuedId = (number: number) =>
  QueuedMessageId.make(`00000000-0000-4000-8000-00000000000${number}`);

const refusedFor = (
  reason: SendRefusal,
  refusedFor: RefusedFor | undefined,
  turnModeUnknown = false,
): FailedRequest => ({
  _tag: "NotSent",
  why: { _tag: "Refused", reason, turnModeUnknown, refusedFor },
});

const holding = ({
  turns = [],
  items = [],
  waiting = [],
  permissionMode = "askForApproval",
  revision = 0,
  newestChange = 0,
  held = false,
}: {
  readonly turns?: ReadonlyArray<{
    readonly id: TurnId;
    readonly ended?: boolean;
    readonly permissionMode?: PermissionMode | null;
  }>;
  readonly items?: ReadonlyArray<{ readonly id: SessionItemId; readonly closed?: boolean }>;
  readonly waiting?: ReadonlyArray<QueuedMessageId>;
  readonly permissionMode?: PermissionMode;
  readonly revision?: number;
  readonly newestChange?: number;
  readonly held?: boolean;
}): RefusalGrounds => ({
  record: {
    newestChange,
    turns: turns.map((held) => ({
      id: held.id,
      end: held.ended === true ? ended : null,
      permissionMode: held.permissionMode === undefined ? "askForApproval" : held.permissionMode,
    })),
    items: items.map((held) => ({
      id: held.id,
      closing: held.closed === true ? "completed" : null,
    })),
    queue: { held, messages: waiting.map((id) => ({ id })) },
  },
  settings: {
    settings: new SessionSettings({ permissionMode, plan: false }),
    revision,
  },
});

describe("what the session view says of a message refused for the running Turn's Permission Mode", () => {
  it("says the Turn runs in a different Permission Mode when the Turn's mode was known as the refusal arrived", () => {
    expect(failedRequestText(refusedFor("permissionModeChanged", undefined))).toBe(
      text("session.refused.permissionModeChanged"),
    );
  });

  it("says the Turn's Permission Mode could not be confirmed when it was not known as the refusal arrived, whatever the record holds later", () => {
    expect(failedRequestText(refusedFor("permissionModeChanged", undefined, true))).toBe(
      text("session.refused.permissionModeUnknown"),
    );
  });
});

describe("what the session view says of a message whose id the Host refused", () => {
  it("says so in DM Bench's own words, and not that the Session holds the message already", () => {
    expect(failedRequestText(refusedFor("itemIdTaken", undefined))).toBe(
      "Not sent: the message's id was used before. Send it again.",
    );
  });
});

describe("what the session view says of a Queued Message", () => {
  it.each([
    { reason: "modeNotRunnable", advice: "Pick another mode, then send it." },
    { reason: "notRunnable", advice: "Write the message again with other picks." },
  ] as const)(
    "says what to do in its own words alone where one was not sent now as $reason",
    ({ advice, reason }) => {
      const said = failedRequestText(refusedFor(reason, undefined));

      expect(said).toMatch(/^Not sent: /u);
      expect(said.endsWith(advice)).toBe(true);
    },
  );

  it("says in its own words why one was not edited, removed or moved", () => {
    const said = (
      [
        "sessionNotFound",
        "messageEmpty",
        "commandHeldBack",
        "imageNotFound",
        "hostStopping",
      ] as const
    ).map((reason) =>
      failedRequestText({ _tag: "QueueNotChanged", why: { _tag: "Refused", reason } }),
    );

    expect(said).toEqual([
      text("session.settingsRefused.sessionNotFound"),
      text("session.refused.messageEmpty"),
      text("session.queue.notSaved.commandHeldBack"),
      text("session.queue.notSaved.imageNotFound"),
      text("session.queue.notSaved.otherReason"),
    ]);
  });
});

describe("how long the session view says why a message was not sent", () => {
  it("says a Turn runs in another Permission Mode also while the Window does not hold that Turn yet or holds another, until it holds that the Turn ended", () => {
    const failed = refusedFor("permissionModeChanged", {
      _tag: "TurnInAnotherMode",
      turnId: turn,
      settingsRevision: 4,
      recordChange: 0,
    });
    const nextRuns = [{ id: turn, ended: true }, { id: nextTurn }];

    expect(stillHolds(failed, holding({}))).toBe(true);
    expect(stillHolds(failed, { record: undefined, settings: undefined })).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: nextTurn }] }))).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: turn }] }))).toBe(true);
    expect(stillHolds(failed, holding({ turns: nextRuns }))).toBe(false);
  });

  it("says a Turn runs in another Permission Mode until the Turn ended, or until the Window holds settings as late as those refused, or later, on the Turn's mode", () => {
    const failed = refusedFor("permissionModeChanged", {
      _tag: "TurnInAnotherMode",
      turnId: turn,
      settingsRevision: 4,
      recordChange: 0,
    });
    const inTheTurn = (
      permissionMode: PermissionMode,
      revision: number,
      turnMode: PermissionMode | null = "askForApproval",
    ) => holding({ turns: [{ id: turn, permissionMode: turnMode }], permissionMode, revision });

    expect(stillHolds(failed, holding({ revision: 9 }))).toBe(true);
    expect(stillHolds(failed, inTheTurn("askForApproval", 3))).toBe(true);
    expect(stillHolds(failed, inTheTurn("acceptEdits", 4))).toBe(true);
    expect(stillHolds(failed, inTheTurn("acceptEdits", 6))).toBe(true);
    expect(stillHolds(failed, inTheTurn("askForApproval", 6, null))).toBe(true);
    expect(stillHolds(failed, { ...inTheTurn("askForApproval", 6), settings: undefined })).toBe(
      true,
    );
    expect(stillHolds(failed, inTheTurn("askForApproval", 4))).toBe(false);
    expect(stillHolds(failed, inTheTurn("askForApproval", 6))).toBe(false);
    expect(
      stillHolds(
        failed,
        holding({ turns: [{ id: turn, ended: true }], permissionMode: "acceptEdits", revision: 3 }),
      ),
    ).toBe(false);
  });

  it("says a Turn runs in another Permission Mode while the Window's Session Record is older than the one the Host compared, though the settings it holds are current and on the mode it holds of the Turn", () => {
    const failed = refusedFor("permissionModeChanged", {
      _tag: "TurnInAnotherMode",
      turnId: turn,
      settingsRevision: 4,
      recordChange: 7,
    });
    const recordAt = (newestChange: number) =>
      holding({
        turns: [{ id: turn }],
        permissionMode: "askForApproval",
        revision: 4,
        newestChange,
      });

    expect(stillHolds(failed, recordAt(6))).toBe(true);
    expect(stillHolds(failed, { ...recordAt(7), record: undefined })).toBe(true);
    expect(stillHolds(failed, recordAt(7))).toBe(false);
    expect(stillHolds(failed, recordAt(9))).toBe(false);
  });

  it("says Background Tasks run until the Window holds each of them ended", () => {
    const failed = refusedFor("backgroundTasksRunning", {
      _tag: "BackgroundTasks",
      itemIds: [task, otherTask],
    });

    expect(stillHolds(failed, holding({ items: [{ id: task, closed: true }] }))).toBe(true);
    expect(
      stillHolds(failed, holding({ items: [{ id: task, closed: true }, { id: otherTask }] })),
    ).toBe(true);
    expect(
      stillHolds(
        failed,
        holding({
          items: [
            { id: task, closed: true },
            { id: otherTask, closed: true },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("says that a request waits until the Window holds that request answered, whatever others wait", () => {
    const failed = refusedFor("requestOpen", { _tag: "OpenRequest", itemId: task });

    expect(stillHolds(failed, holding({}))).toBe(true);
    expect(stillHolds(failed, holding({ items: [{ id: task }] }))).toBe(true);
    expect(
      stillHolds(failed, holding({ items: [{ id: task, closed: true }, { id: otherTask }] })),
    ).toBe(false);
  });

  it("says that a Clear all with a lost answer may have left messages waiting until the Window holds that none of its messages waits, whatever others wait", () => {
    const ids = [queuedId(1), queuedId(2)];
    const failed: FailedRequest = {
      _tag: "QueueNotChanged",
      why: { _tag: "NotAllAnswered", detail: "gone", ids },
    };

    expect(failedRequestText(failed)).toBe(text("session.queue.notAllAnswered"));
    expect(failedRequestText(failed)).not.toMatch(/^Not changed/u);
    expect(stillHolds(failed, holding({ waiting: ids }))).toBe(true);
    expect(stillHolds(failed, holding({ waiting: ids.slice(1) }))).toBe(true);
    expect(stillHolds(failed, { record: undefined, settings: undefined })).toBe(true);
    expect(stillHolds(failed, holding({ waiting: [queuedId(3)] }))).toBe(false);
    expect(stillHolds(failed, holding({}))).toBe(false);
  });

  it("says that a Resume did not go through until the Window holds the queue released", () => {
    const failed: FailedRequest = {
      _tag: "QueueNotResumed",
      why: { _tag: "NotReached", detail: "gone" },
    };

    expect(failedRequestText(failed)).toBe(text("session.queue.notResumed.unreachable"));
    expect(stillHolds(failed, holding({ held: true }))).toBe(true);
    expect(stillHolds(failed, { record: undefined, settings: undefined })).toBe(true);
    expect(stillHolds(failed, holding({}))).toBe(false);
  });

  it("keeps saying a refusal the Host named no cause for, and every other failure", () => {
    const quiet = holding({});
    expect(stillHolds(refusedFor("imageTooLarge", undefined), quiet)).toBe(true);
    expect(stillHolds(refusedFor("hostStopping", undefined), quiet)).toBe(true);
    expect(
      stillHolds({ _tag: "NotSent", why: { _tag: "NotReached", detail: "gone" } }, quiet),
    ).toBe(true);
    expect(
      stillHolds({ _tag: "NotStopped", why: { _tag: "NotReached", detail: "gone" } }, quiet),
    ).toBe(true);
  });

  it("says that the Host refused a Client Request whose id was used before, without that id", () => {
    const detail = "The id 00000000-0000-4000-8000-000000000009 was used before.";

    expect(failedRequestText({ _tag: "NotStopped", why: { _tag: "RequestIdUsed", detail } })).toBe(
      text("problem.requestIdUsed"),
    );
    expect(text("problem.requestIdUsed", { detail })).not.toContain(detail);
  });
});
