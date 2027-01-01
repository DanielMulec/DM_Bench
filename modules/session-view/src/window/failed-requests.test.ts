import { text } from "@dm-bench/core/texts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  ImageId,
  QueuedMessageId,
  SessionItemId,
  SessionSettings,
  TurnEnd,
  TurnId,
} from "@dm-bench/core/shapes";
import type {
  PermissionMode,
  RefusedFor,
  SendRefusal,
  SettingsChange,
} from "@dm-bench/core/shapes";

import { failedRequestText, stillHolds } from "./failed-requests.ts";
import type { FailedRequest, QueuedChange, RefusalGrounds } from "./failed-requests.ts";

const turn = TurnId.make("turn-1");
const nextTurn = TurnId.make("turn-2");
const [task, otherTask] = [SessionItemId.make("task-1"), SessionItemId.make("task-2")];
const ended = new TurnEnd({ at: DateTime.makeUnsafe(9000), reason: "completed", message: null });

const queuedId = (number: number) =>
  QueuedMessageId.make(`00000000-0000-4000-8000-00000000000${number}`);

const imageId = (number: number) => ImageId.make(`00000000-0000-4000-9000-00000000000${number}`);

const notReached = { _tag: "NotReached" } as const;
const nothingHeld: RefusalGrounds = { record: undefined, settings: undefined };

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
  readonly waiting?: ReadonlyArray<
    | QueuedMessageId
    | {
        readonly id: QueuedMessageId;
        readonly text: string;
        readonly images: ReadonlyArray<ImageId>;
      }
  >;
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
    queue: {
      held,
      messages: waiting.map((message) =>
        typeof message === "string"
          ? { id: message, text: "", images: [] }
          : { ...message, images: message.images.map((id) => ({ id })) },
      ),
    },
  },
  settings: {
    settings: new SessionSettings({ permissionMode, plan: false }),
    revision,
  },
});

const notDone = (asked: QueuedChange): FailedRequest => ({
  _tag: "QueueNotChanged",
  why: notReached,
  asked,
});
const waits = (failed: FailedRequest, waiting: Parameters<typeof holding>[0]["waiting"] = []) =>
  stillHolds(failed, holding({ waiting }));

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
      failedRequestText({
        _tag: "QueueNotChanged",
        why: { _tag: "Refused", reason },
        asked: undefined,
      }),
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
      why: { _tag: "NotAllAnswered", ids },
      asked: undefined,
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
      why: notReached,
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
    expect(stillHolds({ _tag: "NotSent", why: notReached }, quiet)).toBe(true);
  });

  it("says that the Host refused a Client Request whose id was used before", () => {
    expect(
      failedRequestText({
        _tag: "NotStopped",
        why: { _tag: "RequestIdUsed" },
        turnId: turn,
        request: null,
      }),
    ).toBe(text("problem.requestIdUsed"));
  });
});

describe("how long the session view says that a Stop or an answer was not carried out", () => {
  it("says that a Turn was not stopped until the Window holds that Turn ended, whatever others run", () => {
    const failed: FailedRequest = {
      _tag: "NotStopped",
      why: notReached,
      turnId: turn,
      request: null,
    };
    const nextRuns = [{ id: turn, ended: true }, { id: nextTurn }];

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: turn }] }))).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: turn, ended: true }] }))).toBe(false);
    expect(stillHolds(failed, holding({ turns: nextRuns }))).toBe(false);
    expect(stillHolds(failed, holding({ turns: [{ id: nextTurn }] }))).toBe(false);
  });

  it("keeps saying that a Turn was not stopped where the Window held none as it was asked", () => {
    const failed: FailedRequest = {
      _tag: "NotStopped",
      why: notReached,
      turnId: null,
      request: null,
    };

    expect(stillHolds(failed, holding({}))).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: turn, ended: true }] }))).toBe(true);
  });

  it("says that a Stop on a request's card did nothing also while that request is open after its Turn was cut", () => {
    const failed: FailedRequest = {
      _tag: "NotStopped",
      why: notReached,
      turnId: turn,
      request: task,
    };
    const cut = [{ id: turn, ended: true }];

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(stillHolds(failed, holding({ turns: [{ id: turn }], items: [{ id: task }] }))).toBe(
      true,
    );
    expect(stillHolds(failed, holding({ turns: cut, items: [{ id: task }] }))).toBe(true);
    expect(stillHolds(failed, holding({ turns: cut, items: [{ id: task, closed: true }] }))).toBe(
      false,
    );
  });

  it("says that a Background Task was not stopped until the Window holds it closed, whatever others run", () => {
    const failed: FailedRequest = { _tag: "TaskNotStopped", why: notReached, itemId: task };

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(stillHolds(failed, holding({ items: [{ id: task }] }))).toBe(true);
    expect(
      stillHolds(failed, holding({ items: [{ id: task, closed: true }, { id: otherTask }] })),
    ).toBe(false);
  });

  it("says that a request was not answered until the Window holds that request closed, whatever others wait", () => {
    const failed: FailedRequest = { _tag: "NotAnswered", why: notReached, itemId: task };

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(stillHolds(failed, holding({ items: [{ id: task }] }))).toBe(true);
    expect(
      stillHolds(failed, holding({ items: [{ id: task, closed: true }, { id: otherTask }] })),
    ).toBe(false);
  });

  it("keeps saying that the Host refused an answer once the request is closed, as another answer closed it", () => {
    const failed: FailedRequest = {
      _tag: "NotAnswered",
      why: { _tag: "Refused", reason: "requestNotOpen" },
      itemId: task,
    };

    expect(stillHolds(failed, holding({ items: [{ id: task, closed: true }] }))).toBe(true);
  });
});

const notChanged = (
  asked: SettingsChange,
  why: Extract<FailedRequest, { readonly _tag: "NotChanged" }>["why"] = notReached,
): FailedRequest => ({ _tag: "NotChanged", why, asked });
const setTo = (settings: Partial<SessionSettings> = {}): RefusalGrounds => ({
  record: undefined,
  settings: {
    settings: new SessionSettings({
      permissionMode: "askForApproval",
      plan: false,
      picks: {},
      ...settings,
    }),
    revision: 1,
  },
});

describe("how long the session view says that a Session's settings were not changed", () => {
  it.each<{
    readonly what: string;
    readonly asked: SettingsChange;
    readonly not: Partial<SessionSettings>;
    readonly done: Partial<SessionSettings>;
  }>([
    {
      what: "a Permission Mode",
      asked: { permissionMode: "acceptEdits" },
      not: { plan: true },
      done: { permissionMode: "acceptEdits" },
    },
    {
      what: "Plan on",
      asked: { plan: true },
      not: { permissionMode: "acceptEdits" },
      done: { plan: true },
    },
    { what: "Plan off", asked: { plan: false }, not: { plan: true }, done: {} },
    {
      what: "a Model",
      asked: { picks: { model: "big" } },
      not: { picks: { model: "small" } },
      done: { picks: { model: "big", thinkingLevel: "low" } },
    },
    {
      what: "a Model on Default",
      asked: { picks: { model: null } },
      not: { picks: { model: "big" } },
      done: { picks: { thinkingLevel: "low" } },
    },
    {
      what: "several at once",
      asked: { plan: true, picks: { model: "big", thinkingLevel: null } },
      not: { plan: true, picks: { model: "big", thinkingLevel: "low" } },
      done: { plan: true, picks: { model: "big" } },
    },
  ])(
    "says so of $what until the Window holds settings that have it, whatever else they hold",
    ({ asked, done, not }) => {
      const failed = notChanged(asked);

      expect(failedRequestText(failed)).toBe(text("session.notChanged.unreachable"));
      expect(stillHolds(failed, nothingHeld)).toBe(true);
      expect(stillHolds(failed, setTo(not))).toBe(true);
      expect(stillHolds(failed, setTo(done))).toBe(false);
    },
  );

  it("says why the Host refused a change until another Client's change gave the settings what was asked for", () => {
    const failed = notChanged(
      { picks: { model: "big" } },
      { _tag: "Refused", reason: "notDeclared" },
    );

    expect(failedRequestText(failed)).toBe(text("session.settingsRefused.notDeclared"));
    expect(stillHolds(failed, setTo())).toBe(true);
    expect(stillHolds(failed, setTo({ plan: true }))).toBe(true);
    expect(stillHolds(failed, setTo({ picks: { model: "big" } }))).toBe(false);
  });
});

describe("how long the session view says that a Queued Message was not changed", () => {
  const [first, second, third, fourth] = [queuedId(1), queuedId(2), queuedId(3), queuedId(4)];
  it("says so of a removal until the message no longer waits, whatever others wait", () => {
    const failed = notDone({ _tag: "Remove", id: first });

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(waits(failed, [first, second])).toBe(true);
    expect(waits(failed, [second])).toBe(false);
    expect(waits(failed)).toBe(false);
  });

  it("says so of a move up until the message stands before the one it was to pass, or either no longer waits", () => {
    const failed = notDone({ _tag: "Move", id: third, to: "up", neighbourId: second });

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(waits(failed, [first, second, third])).toBe(true);
    expect(waits(failed, [fourth, first, second, third])).toBe(true);
    expect(waits(failed, [second, fourth, third])).toBe(true);
    expect(waits(failed, [second, third])).toBe(true);
    expect(waits(failed, [first, third, second])).toBe(false);
    expect(waits(failed, [third, first, second])).toBe(false);
    expect(waits(failed, [first, second])).toBe(false);
    expect(waits(failed, [first, third])).toBe(false);
  });

  it("says so of a move down until the message stands behind the one it was to pass, or either no longer waits", () => {
    const failed = notDone({ _tag: "Move", id: first, to: "down", neighbourId: second });

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(waits(failed, [first, second, third])).toBe(true);
    expect(waits(failed, [fourth, first, second, third])).toBe(true);
    expect(waits(failed, [second, first, third])).toBe(false);
    expect(waits(failed, [second, third])).toBe(false);
    expect(waits(failed, [first, third])).toBe(false);
  });

  it("says so of an edit until the message has its text and its images in their order, or no longer waits", () => {
    const images = [imageId(1), imageId(2)];
    const failed = notDone({ _tag: "Edit", id: first, text: "Edited.", imageIds: images });
    const holdsWith = (text: string, held: ReadonlyArray<ImageId>) =>
      waits(failed, [{ id: first, text, images: held }, second]);

    expect(stillHolds(failed, nothingHeld)).toBe(true);
    expect(holdsWith("As sent.", images)).toBe(true);
    expect(holdsWith("Edited.", [])).toBe(true);
    expect(holdsWith("Edited.", [imageId(1)])).toBe(true);
    expect(holdsWith("Edited.", [imageId(2), imageId(1)])).toBe(true);
    expect(holdsWith("Edited.", [...images, imageId(3)])).toBe(true);
    expect(holdsWith("Edited.", images)).toBe(false);
    expect(waits(failed, [second])).toBe(false);
  });

  it("says why the Host refused an edit until the message no longer waits, also of an edit that changed nothing", () => {
    const failed: FailedRequest = {
      _tag: "QueueNotChanged",
      why: { _tag: "Refused", reason: "imageNotFound" },
      asked: { _tag: "Edit", id: first, text: "As sent.", imageIds: [imageId(1)] },
    };

    expect(waits(failed, [{ id: first, text: "Before.", images: [imageId(1)] }])).toBe(true);
    expect(waits(failed, [{ id: first, text: "As sent.", images: [imageId(1)] }])).toBe(true);
    expect(waits(failed, [second])).toBe(false);
  });

  it("keeps saying why a Clear all failed where no answer was lost", () => {
    const failed: FailedRequest = {
      _tag: "QueueNotChanged",
      why: { _tag: "Refused", reason: "sessionNotFound" },
      asked: undefined,
    };

    expect(waits(failed)).toBe(true);
  });
});
