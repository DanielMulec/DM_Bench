import {
  BackgroundTask,
  emptyQueue,
  HarnessDescription,
  QueuedMessage,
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

import { shownQueue, whileTurnRunsOf } from "./shown-queue.ts";
import { shownSession } from "./shown-session.ts";

const turnId = TurnId.make("a-turn");
const running = new Turn({
  id: turnId,
  conversation: new TurnConversation({ id: "one", harness: "a-harness", conversationId: null }),
  startedAt: DateTime.makeUnsafe(0),
  end: null,
  usage: null,
});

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
    id: SessionItemId.make(id),
    text: id,
    images: [],
    sentBy: "window",
    waitsForBackgroundTasks,
  });

const pending = (id: string, waits: boolean) => ({
  id: SessionItemId.make(id),
  text: id,
  images: [],
  queued: waits,
});

const recordWith = (
  items: ReadonlyArray<SessionItem>,
  queue: SessionQueue = emptyQueue,
  turns: ReadonlyArray<Turn> = [],
) => ({ newestChange: 1, items, turns, queue });

describe("the queue as the session view shows it", () => {
  it("lists a message on its way last, until the Host has it, also as the Session Item it became", () => {
    const sent = [pending("saved", true), pending("on-its-way", true), pending("taken", true)];
    const queue = new SessionQueue({ held: false, messages: [queued("saved")] });
    const taken = new UserMessage({
      text: "taken",
      sentBy: "window",
      queuedAs: SessionItemId.make("taken"),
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

    const shown = shownSession(record, [pending("waits", true), pending("goes-in", false)]);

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
    stopAsked: null,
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
    expect(whileTurnRunsOf({ ...now, stopAsked: turnId })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, stopAsked: TurnId.make("another") })).toEqual({
      enter: "send",
      offersBoth: true,
    });
  });
});
