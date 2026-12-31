import {
  BackgroundTask,
  emptyQueue,
  HarnessDescription,
  QueuedMessage,
  QueuedMessageId,
  SessionItem,
  SessionItemId,
  SessionQueue,
  Turn,
  TurnConversation,
  TurnId,
  UserMessage,
} from "@dm-bench/core/shapes";
import type { Capability } from "@dm-bench/core/shapes";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { sendingBy, shownQueue, whileTurnRunsOf } from "./shown-queue.ts";
import { shownSession } from "./shown-session.ts";

const turnId = TurnId.make("a-turn");
const turnWith = ({ stopping }: { readonly stopping: boolean }) =>
  new Turn({
    id: turnId,
    conversation: new TurnConversation({ id: "one", harness: "a-harness", conversationId: null }),
    startedAt: DateTime.makeUnsafe(0),
    end: null,
    stopping,
    usage: null,
  });
const running = turnWith({ stopping: false });

const stoppingTurn = turnWith({ stopping: true });

const itemOf = (
  id: string,
  content: SessionItem["content"],
  closing: SessionItem["closing"] = null,
) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId,
    closing,
    position: 0,
    subagent: null,
    content,
  });

const task = (closing: SessionItem["closing"]) =>
  itemOf(
    "a-task",
    new BackgroundTask({
      kind: "command",
      title: "Serve",
      asked: "serve",
      toolCall: null,
      activity: null,
      endLine: null,
      ranForMillis: null,
      startedAt: null,
    }),
    closing,
  );

const queued = (id: string, waitsForBackgroundTasks = false) =>
  new QueuedMessage({
    id: QueuedMessageId.make(id),
    text: id,
    images: [],
    sentBy: "window",
    waitsForBackgroundTasks,
  });

const pending = (id: string, goesTo: "conversation" | "queue") => ({
  id: SessionItemId.make(id),
  text: id,
  images: [],
  goesTo,
});

const recordWith = (
  items: ReadonlyArray<SessionItem>,
  queue: SessionQueue = emptyQueue,
  turns: ReadonlyArray<Turn> = [],
) => ({ newestChange: 1, items, turns, queue });

describe("the queue as the session view shows it", () => {
  it("lists a message on its way last, until the Host has it, also as the Session Item it became", () => {
    const sent = ["saved", "on-its-way", "taken"].map((id) => pending(id, "queue"));
    const queue = new SessionQueue({ held: false, messages: [queued("saved")] });
    const taken = new UserMessage({
      text: "taken",
      sentBy: "window",
      queuedAs: QueuedMessageId.make("taken"),
    });

    const { messages } = shownQueue(recordWith([itemOf("by-the-host", taken)], queue), sent);

    expect(messages.map(({ id, saving }) => [id, saving])).toEqual([
      ["saved", false],
      ["on-its-way", true],
    ]);
  });

  it("leaves a message on its way out of the conversation where it waits, and one that went back to the queue", () => {
    const back = new UserMessage({ text: "back", sentBy: "window", backInQueue: true });
    const record = recordWith([itemOf("back", back, "interrupted")]);

    const shown = shownSession(record, [
      pending("waits", "queue"),
      pending("goes-in", "conversation"),
    ]);

    expect(shown.flatMap((entry) => (entry._tag === "Message" ? [entry.id] : []))).toEqual([
      "goes-in",
    ]);
  });

  it("says that a message waits for the background tasks only while one is open", () => {
    const queue = new SessionQueue({ held: true, messages: [queued("next", true)] });
    const waits = (closing: SessionItem["closing"]) =>
      shownQueue(recordWith([task(closing)], queue), []).messages[0]?.waitsForBackgroundTasks;

    expect([waits(null), waits("completed")]).toEqual([true, false]);
  });
});

const harnessWith = (capabilities: ReadonlyArray<Capability>) =>
  new HarnessDescription({
    name: "Some Harness",
    installCommand: "install",
    signInCommand: "sign-in",
    conversationRetentionSetting: "keepDays",
    capabilities,
  });

describe("what becomes of a message while a Turn runs", () => {
  const now = {
    record: recordWith([], emptyQueue, [running]),
    pending: [],
    draft: "Hello",
    harness: harnessWith(["messageWhileTurnRuns"]),
    setting: "send",
  } as const;
  const onlyWaits = { enter: "queue", offersBoth: false };

  it("is nothing special while none runs, and else what the setting says, with ⌘Enter for the other", () => {
    expect(whileTurnRunsOf({ ...now, record: recordWith([]) })).toBeNull();
    expect(whileTurnRunsOf(now)).toEqual({ enter: "send", offersBoth: true });
    expect(whileTurnRunsOf({ ...now, setting: "queue" })).toEqual({
      enter: "queue",
      offersBoth: true,
    });
  });

  it("is to wait, on both keys, for a Slash Command, where the Harness takes none meanwhile and once the Turn is being stopped", () => {
    expect(whileTurnRunsOf({ ...now, draft: "/compact" })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, harness: harnessWith([]) })).toEqual(onlyWaits);
    const stopping = recordWith([], emptyQueue, [stoppingTurn]);
    expect(whileTurnRunsOf({ ...now, record: stopping })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, draft: "/compact", setting: null })).toEqual(onlyWaits);
  });

  it("is not known while the Host has not told the setting", () => {
    expect(whileTurnRunsOf({ ...now, setting: null })).toEqual({ enter: null, offersBoth: true });
  });

  it("takes a Turn to run while a message on its way may start one, and not for one that goes to the queue", () => {
    const idle = { ...now, record: recordWith([]) };

    expect(whileTurnRunsOf({ ...idle, pending: [pending("starts", "conversation")] })).toEqual({
      enter: "send",
      offersBoth: true,
    });
    expect(whileTurnRunsOf({ ...idle, pending: [pending("waits", "queue")] })).toBeNull();
  });
});

const record = recordWith([], emptyQueue, [running]);

const bothKeys = (now: Parameters<typeof sendingBy>[1]) => [
  sendingBy("Enter", now),
  sendingBy("CommandEnter", now),
];

const keysSetTo = (setting: "send" | "queue", offersBoth: boolean) =>
  bothKeys({ record, setting, whileTurnRuns: { enter: setting, offersBoth } });

const recordWaiting = (held: boolean) =>
  recordWith([], new SessionQueue({ held, messages: [queued("next")] }));

describe("how a key sends a message", () => {
  const into = { chosen: "send", goesTo: "conversation" };
  const toTheQueue = { chosen: "queue", goesTo: "queue" };

  it("is by the setting on Enter and the other way on ⌘Enter, and to the queue on both where it can only wait", () => {
    expect(keysSetTo("send", true)).toEqual([into, toTheQueue]);
    expect(keysSetTo("queue", true)).toEqual([toTheQueue, into]);
    expect(keysSetTo("queue", false)).toEqual([toTheQueue, toTheQueue]);
  });

  it("is none while a Turn runs, or may, and the setting is not told; with no Turn both keys send", () => {
    const setting = null;

    expect(bothKeys({ record, setting, whileTurnRuns: { enter: null, offersBoth: true } })).toEqual(
      [null, null],
    );
    expect(bothKeys({ record: undefined, setting, whileTurnRuns: null })).toEqual([null, null]);
    expect(bothKeys({ record: recordWith([]), setting, whileTurnRuns: null })).toEqual([
      into,
      into,
    ]);
  });

  it("is behind the Queued Messages while no Turn runs, but for held ones, which it goes ahead of", () => {
    const idle = { setting: "send", whileTurnRuns: null } as const;
    const by = [false, true].map((held) =>
      sendingBy("Enter", { ...idle, record: recordWaiting(held) }),
    );

    expect(by.map((sending) => sending?.goesTo)).toEqual(["queue", "conversation"]);
  });
});
