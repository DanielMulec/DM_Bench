import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import {
  HostId,
  Project,
  ProjectId,
  ProjectWithSessions,
  RowTurnEnd,
  SessionId,
  SessionItemId,
  SessionRow,
  SessionRowChanged,
  TurnId,
  WholeList,
} from "../shapes.ts";
import type { ListUpdate, TurnEndReason } from "../shapes.ts";
import { text } from "../texts.ts";
import { heldWith, nothingHeld } from "./held.ts";
import { noRequestsNotified, notificationsFor } from "./notifications.ts";

const hostId = HostId.make("a-host");
const project = new Project({
  id: ProjectId.make("a-project"),
  folder: "/Users/someone/code/app",
  projectTrust: true,
});

interface Facts {
  readonly ended?: string;
  readonly reason?: TurnEndReason;
  readonly held?: boolean;
  readonly asks?: string;
}

const rowWith = ({ asks, ended, held = false, reason = "completed" }: Facts) =>
  new SessionRow({
    id: SessionId.make("a-session"),
    projectId: project.id,
    title: "A Session",
    state: asks === undefined ? "working" : "waitingForUser",
    openRequest: asks === undefined ? null : SessionItemId.make(asks),
    lastActivity: DateTime.makeUnsafe(0),
    turnEnd:
      ended === undefined
        ? null
        : new RowTurnEnd({
            turn: TurnId.make(ended),
            reason,
            at: DateTime.makeUnsafe(0),
            held,
          }),
    lastSeen: null,
  });

const whole = (facts: Facts) =>
  new WholeList({
    projects: [new ProjectWithSessions({ project, sessions: [rowWith(facts)] })],
  });

const changed = (facts: Facts) => new SessionRowChanged({ row: rowWith(facts) });

const toldAfterEach = (updates: ReadonlyArray<ListUpdate>) => {
  let held = nothingHeld;
  let notified = noRequestsNotified;
  return updates.map((update) => {
    const [asked, after] = notificationsFor(held, notified, hostId, update);
    held = heldWith(held, hostId, update);
    notified = after;
    return asked.map(({ body }) => body);
  });
};

const finished = text("notification.finished", { project: "app" });
const failed = text("notification.failed", { project: "app" });
const waiting = text("notification.waitingForUser", { project: "app" });

describe("what a Client notifies of a Turn's end", () => {
  it("is nothing while the end is held, and finished once as it is released", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({}),
        changed({ ended: "first", held: true }),
        changed({ ended: "first", held: true }),
        changed({ ended: "first" }),
        changed({ ended: "first" }),
      ]),
      [[], [], [], [finished], []],
    );
  });

  it("is finished at once for an end that is not held, and nothing more when it is held later and released again", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({}),
        changed({ ended: "first" }),
        changed({ ended: "first", held: true }),
        changed({ ended: "first" }),
      ]),
      [[], [finished], [], []],
    );
  });

  it("is nothing for a held end that a newer Turn overtook, and finished for the newer one alone", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({}),
        changed({ ended: "first", held: true }),
        changed({ ended: "second", held: true }),
        changed({ ended: "second" }),
      ]),
      [[], [], [], [finished]],
    );
  });

  it("is nothing for what a whole list tells: an end not held, held later and released again, and one released while the connection was lost", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({ ended: "first" }),
        changed({ ended: "first", held: true }),
        changed({ ended: "first" }),
        changed({ ended: "second", held: true }),
        whole({ ended: "second" }),
        changed({ ended: "second" }),
      ]),
      [[], [], [], [], [], []],
    );
  });

  it("is finished for an end that the whole list told as held, once a change of its row releases it", () => {
    assert.deepStrictEqual(
      toldAfterEach([whole({ ended: "first", held: true }), changed({ ended: "first" })]),
      [[], [finished]],
    );
  });

  it("is failed at once, also after a held end, and nothing for an end that was stopped or cut", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({ ended: "first", held: true }),
        changed({ ended: "second", reason: "failed" }),
        changed({ ended: "third", reason: "interrupted" }),
        changed({ ended: "fourth", reason: "hostStopped" }),
      ]),
      [[], [failed], [], []],
    );
  });

  it("is waiting for the user alone and at once while a request holds the end, and finished once it is released", () => {
    assert.deepStrictEqual(
      toldAfterEach([
        whole({}),
        changed({ ended: "first", held: true }),
        changed({ ended: "first", held: true, asks: "a-request" }),
        changed({ ended: "first", held: true }),
        changed({ ended: "first" }),
      ]),
      [[], [], [waiting], [], [finished]],
    );
  });
});
