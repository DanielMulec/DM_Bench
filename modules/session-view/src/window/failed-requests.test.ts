import { text } from "@dm-bench/core/texts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { SessionItemId, TurnEnd, TurnId } from "@dm-bench/core/shapes";
import type { PermissionMode, SendRefusal, RefusedFor } from "@dm-bench/core/shapes";

import { failedRequestText, stillHolds } from "./failed-requests.ts";
import type { FailedRequest, RefusalGrounds } from "./failed-requests.ts";

const turn = TurnId.make("turn-1");
const nextTurn = TurnId.make("turn-2");
const request = SessionItemId.make("request-1");
const [task, otherTask] = [SessionItemId.make("task-1"), SessionItemId.make("task-2")];
const ended = new TurnEnd({ at: DateTime.makeUnsafe(9000), reason: "completed", message: null });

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
  permissionMode = "askForApproval",
}: {
  readonly turns?: ReadonlyArray<{
    readonly id: TurnId;
    readonly ended?: boolean;
    readonly permissionMode?: PermissionMode | null;
  }>;
  readonly items?: ReadonlyArray<{ readonly id: SessionItemId; readonly closed?: boolean }>;
  readonly permissionMode?: PermissionMode;
}): RefusalGrounds => ({
  record: {
    turns: turns.map((held) => ({
      id: held.id,
      end: held.ended === true ? ended : null,
      permissionMode: held.permissionMode === undefined ? "askForApproval" : held.permissionMode,
    })),
    items: items.map((held) => ({
      id: held.id,
      closing: held.closed === true ? "completed" : null,
    })),
  },
  permissionMode,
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

describe("how long the session view says why a message was not sent", () => {
  for (const reason of ["turnRunning", "slashCommandWhileTurnRuns"] as const) {
    it(`says ${reason} until the Window holds that the Turn it was refused for ended, also while the Window does not hold that Turn yet or holds another`, () => {
      const failed = refusedFor(reason, { _tag: "Turn", turnId: turn });

      expect(stillHolds(failed, holding({}), false)).toBe(true);
      expect(stillHolds(failed, { record: undefined, permissionMode: undefined }, false)).toBe(
        true,
      );
      expect(stillHolds(failed, holding({ turns: [{ id: nextTurn }] }), false)).toBe(true);
      expect(stillHolds(failed, holding({ turns: [{ id: turn }] }), false)).toBe(true);
      expect(
        stillHolds(
          failed,
          holding({ turns: [{ id: turn, ended: true }, { id: nextTurn }] }),
          false,
        ),
      ).toBe(false);
    });
  }

  it("says a Turn runs in another Permission Mode until the Turn ended, or, once the Window held the Session set to the mode refused, until it holds the Session set to the Turn's mode", () => {
    const failed = refusedFor("permissionModeChanged", {
      _tag: "TurnInAnotherMode",
      turnId: turn,
      sessionMode: "acceptEdits",
    });
    const inTheTurn = (permissionMode: PermissionMode, turnMode: PermissionMode | null) =>
      holding({ turns: [{ id: turn, permissionMode: turnMode }], permissionMode });

    expect(stillHolds(failed, holding({}), true)).toBe(true);
    expect(stillHolds(failed, inTheTurn("acceptEdits", "askForApproval"), true)).toBe(true);
    expect(stillHolds(failed, inTheTurn("askForApproval", "askForApproval"), false)).toBe(true);
    expect(stillHolds(failed, inTheTurn("askForApproval", null), true)).toBe(true);
    expect(stillHolds(failed, inTheTurn("askForApproval", "askForApproval"), true)).toBe(false);
    expect(
      stillHolds(
        failed,
        holding({ turns: [{ id: turn, ended: true }], permissionMode: "acceptEdits" }),
        false,
      ),
    ).toBe(false);
  });

  it("says a request waits until the Window holds it answered, also while it does not hold it yet", () => {
    const failed = refusedFor("requestOpen", { _tag: "Request", itemId: request });

    expect(stillHolds(failed, holding({}), false)).toBe(true);
    expect(stillHolds(failed, holding({ items: [{ id: request }] }), false)).toBe(true);
    expect(stillHolds(failed, holding({ items: [{ id: request, closed: true }] }), false)).toBe(
      false,
    );
  });

  it("says Background Tasks run until the Window holds each of them ended", () => {
    const failed = refusedFor("backgroundTasksRunning", {
      _tag: "BackgroundTasks",
      itemIds: [task, otherTask],
    });

    expect(stillHolds(failed, holding({ items: [{ id: task, closed: true }] }), false)).toBe(true);
    expect(
      stillHolds(
        failed,
        holding({ items: [{ id: task, closed: true }, { id: otherTask }] }),
        false,
      ),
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
        false,
      ),
    ).toBe(false);
  });

  it("keeps saying a refusal the Host named no cause for, and every other failure", () => {
    const quiet = holding({});
    expect(stillHolds(refusedFor("imageTooLarge", undefined), quiet, false)).toBe(true);
    expect(stillHolds(refusedFor("hostStopping", undefined), quiet, false)).toBe(true);
    expect(
      stillHolds({ _tag: "NotSent", why: { _tag: "NotReached", detail: "gone" } }, quiet, false),
    ).toBe(true);
    expect(
      stillHolds({ _tag: "NotStopped", why: { _tag: "NotReached", detail: "gone" } }, quiet, false),
    ).toBe(true);
  });
});
