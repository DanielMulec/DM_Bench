import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import {
  HostId,
  ProjectId,
  RowTurnEnd,
  SessionId,
  SessionItemId,
  SessionRow,
  TurnId,
} from "../shapes.ts";
import type { SessionState, TurnEndReason } from "../shapes.ts";
import { heldSessionOf } from "./held.ts";
import { markOf } from "./marks.ts";

// A Session's row as the Host tells it: its state, how and when its newest Turn that ended
// ended, and when the user last saw it.
const sessionWith = (facts: {
  readonly state?: SessionState;
  readonly ended?: readonly [TurnEndReason, number];
  readonly lastSeen?: number;
}) => {
  const state = facts.state ?? "idle";
  return heldSessionOf(
    HostId.make("a-host"),
    new SessionRow({
      id: SessionId.make("a-session"),
      projectId: ProjectId.make("a-project"),
      title: null,
      state,
      openRequest: state === "waitingForUser" ? SessionItemId.make("a-request") : null,
      lastActivity: DateTime.makeUnsafe(0),
      turnEnd:
        facts.ended === undefined
          ? null
          : new RowTurnEnd({
              turn: TurnId.make("a-turn"),
              reason: facts.ended[0],
              at: DateTime.makeUnsafe(facts.ended[1]),
            }),
      lastSeen: facts.lastSeen === undefined ? null : DateTime.makeUnsafe(facts.lastSeen),
    }),
  );
};

const mark = (facts: Parameters<typeof sessionWith>[0], seenNow = false) =>
  Option.getOrNull(markOf(sessionWith(facts), seenNow));

describe("the mark of a Session's row", () => {
  it("is failed for a Turn that failed or that DM Bench's stop cut, and finished and unread for one that completed, after the user last saw the Session", () => {
    assert.deepStrictEqual(
      [
        mark({ ended: ["failed", 2000], lastSeen: 1000 }),
        mark({ ended: ["hostStopped", 2000], lastSeen: 1000 }),
        mark({ ended: ["completed", 2000], lastSeen: 1000 }),
        mark({ ended: ["completed", 2000] }),
      ],
      ["failed", "failed", "finishedUnread", "finishedUnread"],
    );
  });

  it("is none once the user saw the Session at or after the Turn's end, while the user sees it, after a Stop, and without a Turn that ended", () => {
    assert.deepStrictEqual(
      [
        mark({ ended: ["failed", 2000], lastSeen: 2000 }),
        mark({ ended: ["completed", 2000], lastSeen: 3000 }),
        mark({ ended: ["completed", 2000], lastSeen: 1000 }, true),
        mark({ ended: ["failed", 2000] }, true),
        mark({ ended: ["interrupted", 2000], lastSeen: 1000 }),
        mark({ ended: ["interrupted", 2000] }),
        mark({}),
      ],
      [null, null, null, null, null, null, null],
    );
  });

  it("is the first that applies: waiting for the user before working, working before failed and before finished and unread, also while the user sees the Session", () => {
    assert.deepStrictEqual(
      [
        mark({ state: "waitingForUser", ended: ["failed", 2000], lastSeen: 1000 }),
        mark({ state: "working", ended: ["failed", 2000], lastSeen: 1000 }),
        mark({ state: "working", ended: ["completed", 2000] }),
        mark({ state: "waitingForUser" }, true),
        mark({ state: "working" }, true),
      ],
      ["waitingForUser", "working", "working", "waitingForUser", "working"],
    );
  });
});
