import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";

import { TurnId } from "@dm-bench/core/shapes";
import type { SendRefusal } from "@dm-bench/core/shapes";

import { failedRequestText, stillHolds } from "./failed-requests.ts";
import type { FailedRequest, RefusalGrounds } from "./failed-requests.ts";

const turn = TurnId.make("turn-1");
const nextTurn = TurnId.make("turn-2");

const refused = (turnModeUnknown: boolean) =>
  ({
    _tag: "NotSent",
    why: { _tag: "Refused", reason: "permissionModeChanged", turnModeUnknown },
    inTurn: turn,
  }) as const;

const refusedFor = (reason: SendRefusal, inTurn: TurnId | undefined): FailedRequest => ({
  _tag: "NotSent",
  why: { _tag: "Refused", reason, turnModeUnknown: false },
  inTurn,
});

const quiet: RefusalGrounds = {
  openTurn: undefined,
  running: false,
  tasksOpen: false,
  requestWaiting: false,
};
const inTheTurn: RefusalGrounds = { ...quiet, openTurn: turn, running: true };

describe("what the session view says of a message refused for the running Turn's Permission Mode", () => {
  it("says the Turn runs in a different Permission Mode when the Turn's mode was known as the refusal arrived", () => {
    expect(failedRequestText(refused(false))).toBe(text("session.refused.permissionModeChanged"));
  });

  it("says the Turn's Permission Mode could not be confirmed when it was not known as the refusal arrived, whatever the record holds later", () => {
    expect(failedRequestText(refused(true))).toBe(text("session.refused.permissionModeUnknown"));
  });
});

describe("how long the session view says why a message was not sent", () => {
  for (const reason of [
    "permissionModeChanged",
    "turnRunning",
    "slashCommandWhileTurnRuns",
  ] as const) {
    it(`says ${reason} while the Turn it was refused for runs, and no longer once it has ended or another runs`, () => {
      expect(stillHolds(refusedFor(reason, turn), inTheTurn)).toBe(true);
      expect(stillHolds(refusedFor(reason, turn), quiet)).toBe(false);
      expect(stillHolds(refusedFor(reason, turn), { ...inTheTurn, openTurn: nextTurn })).toBe(
        false,
      );
    });
  }

  it("says a Turn runs, refused before the Turn was held, while a message is on its way or a Turn runs", () => {
    expect(stillHolds(refusedFor("turnRunning", undefined), { ...quiet, running: true })).toBe(
      true,
    );
    expect(stillHolds(refusedFor("turnRunning", undefined), quiet)).toBe(false);
  });

  it("says Background Tasks run while one is open, and no longer once they have ended", () => {
    expect(
      stillHolds(refusedFor("backgroundTasksRunning", undefined), { ...quiet, tasksOpen: true }),
    ).toBe(true);
    expect(stillHolds(refusedFor("backgroundTasksRunning", undefined), quiet)).toBe(false);
  });

  it("says a request waits while one waits", () => {
    expect(
      stillHolds(refusedFor("requestOpen", turn), { ...inTheTurn, requestWaiting: true }),
    ).toBe(true);
    expect(stillHolds(refusedFor("requestOpen", turn), inTheTurn)).toBe(false);
  });

  it("keeps saying what does not depend on the running Turn, and every other failure", () => {
    expect(stillHolds(refusedFor("imageTooLarge", turn), quiet)).toBe(true);
    expect(stillHolds(refusedFor("hostStopping", turn), quiet)).toBe(true);
    expect(
      stillHolds(
        { _tag: "NotSent", why: { _tag: "NotReached", detail: "gone" }, inTurn: turn },
        quiet,
      ),
    ).toBe(true);
    expect(
      stillHolds({ _tag: "NotStopped", why: { _tag: "NotReached", detail: "gone" } }, quiet),
    ).toBe(true);
  });
});
