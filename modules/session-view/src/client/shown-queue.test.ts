import {
  BackgroundTask,
  emptyQueue,
  HarnessDescription,
  HarnessRequest,
  Permission,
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

import { sendingBy, sendNowDoesOf, shownQueue, whileTurnRunsOf } from "./shown-queue.ts";
import { shownSession, unansweredFromNow } from "./shown-session.ts";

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

const openRequest = itemOf(
  "a-request",
  new HarnessRequest({
    request: new Permission({
      toolCall: SessionItemId.make("a-tool-call"),
      tool: "Bash",
      asked: "ls",
      sentence: null,
      reason: null,
      blockedPath: null,
      offersAllowForSession: false,
      answer: null,
    }),
  }),
);

const ids = new Map<string, string>();

/** The UUID of the message with that text, one and the same each time. */
const uuidOf = (message: string): string => {
  const id = ids.get(message) ?? crypto.randomUUID();
  ids.set(message, id);
  return id;
};

const queued = (message: string, waitsForBackgroundTasks = false) =>
  new QueuedMessage({
    id: QueuedMessageId.make(uuidOf(message)),
    text: message,
    images: [],
    sentBy: "window",
    waitsForBackgroundTasks,
  });

const pending = (message: string, goesTo: "conversation" | "queue") => ({
  id: SessionItemId.make(uuidOf(message)),
  text: message,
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
      queuedAs: QueuedMessageId.make(uuidOf("taken")),
    });

    const { messages } = shownQueue(recordWith([itemOf("by-the-host", taken)], queue), sent);

    expect(messages.map((message) => [message.text, message.saving])).toEqual([
      ["saved", false],
      ["on-its-way", true],
    ]);
  });

  it("keeps a message in the list as any other once the wait for the Host's answer is over", () => {
    const record = recordWith([]);
    const unanswered = unansweredFromNow(record, pending("sent", "queue"));

    expect(shownQueue(record, [unanswered]).messages).toMatchObject([
      { text: "sent", saved: false, saving: false },
    ]);
    expect(shownSession(record, [unanswered])).toEqual([]);
  });

  it("leaves a message on its way out of the conversation where it waits, and one that went back to the queue", () => {
    const back = new UserMessage({ text: "back", sentBy: "window", backInQueue: true });
    const record = recordWith([itemOf("back", back, "interrupted")]);

    const shown = shownSession(record, [
      pending("waits", "queue"),
      pending("goes-in", "conversation"),
    ]);

    expect(shown.flatMap((entry) => (entry._tag === "Message" ? [entry.text] : []))).toEqual([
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

describe("what Send now does with a Queued Message", () => {
  const takesThem = harnessWith(["messageWhileTurnRuns"]);
  const [message, command] = [{ text: "One." }, { text: "/compact" }];

  it("starts a Turn while none runs, goes into the running one, and puts first what that one does not take", () => {
    const none = { record: recordWith([]), harness: takesThem, stopAsked: null };
    const oneRuns = { ...none, record: recordWith([], emptyQueue, [running]) };

    expect([message, command].map((one) => sendNowDoesOf(one, none))).toEqual([
      "startsATurn",
      "startsATurn",
    ]);
    expect([message, command].map((one) => sendNowDoesOf(one, oneRuns))).toEqual([
      "goesIntoTheTurn",
      "goesToTheFront",
    ]);
    expect(sendNowDoesOf(message, { ...oneRuns, harness: harnessWith([]) })).toBe("goesToTheFront");
  });

  it("waits for a stop to be done, also one the Host has told nothing of yet, and puts a Slash Command first in the queue that the stop pauses", () => {
    for (const now of [
      { record: recordWith([], emptyQueue, [stoppingTurn]), harness: takesThem, stopAsked: null },
      { record: recordWith([], emptyQueue, [running]), harness: takesThem, stopAsked: running.id },
    ]) {
      expect(sendNowDoesOf(message, now)).toBe("waitsForTheStop");
      expect(sendNowDoesOf(command, now)).toBe("goesToThePausedFront");
      expect(sendNowDoesOf(message, { ...now, harness: harnessWith([]) })).toBe(
        "goesToThePausedFront",
      );
      const queue = new SessionQueue({ held: true, messages: [queued("one")] });
      const paused = { ...now, record: { ...now.record, queue } };
      expect(sendNowDoesOf(command, paused)).toBe("goesToThePausedFront");
    }
  });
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

  it("is to wait, on both keys, for a Slash Command, where the Harness takes none meanwhile, while it waits for an answer and once the Turn is being stopped", () => {
    expect(whileTurnRunsOf({ ...now, draft: "/compact" })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, harness: harnessWith([]) })).toEqual(onlyWaits);
    const stopping = recordWith([], emptyQueue, [stoppingTurn]);
    expect(whileTurnRunsOf({ ...now, record: stopping })).toEqual(onlyWaits);
    const asking = recordWith([openRequest], emptyQueue, [running]);
    expect(whileTurnRunsOf({ ...now, record: asking })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, draft: "/compact", setting: null })).toEqual(onlyWaits);
  });

  it("is to wait from this Client's own Stop on, before the Host tells of it, and for that Turn alone", () => {
    const before = TurnId.make("the-turn-before");

    expect(whileTurnRunsOf({ ...now, stopAsked: turnId })).toEqual(onlyWaits);
    expect(whileTurnRunsOf({ ...now, stopAsked: before })).toEqual({
      enter: "send",
      offersBoth: true,
    });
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
  bothKeys({
    record,
    setting,
    whileTurnRuns: offersBoth ? { enter: setting, offersBoth } : { enter: "queue", offersBoth },
  });

const recordWaiting = (held: boolean) =>
  recordWith([], new SessionQueue({ held, messages: [queued("next")] }));

describe("how a key sends a message", () => {
  const into = { chosen: "send", goesTo: "conversation" };
  const toTheQueue = { chosen: "queue", goesTo: "queue" };

  const mustWait = { chosen: "send", goesTo: "queue" };

  it("is by the setting on Enter and the other way on ⌘Enter", () => {
    expect(keysSetTo("send", true)).toEqual([into, toTheQueue]);
    expect(keysSetTo("queue", true)).toEqual([toTheQueue, into]);
  });

  it("is to the queue on both keys where it can only wait, and says all the same what the user chose", () => {
    expect(keysSetTo("send", false)).toEqual([mustWait, toTheQueue]);
    expect(keysSetTo("queue", false)).toEqual([toTheQueue, mustWait]);
  });

  it("is to the queue while a Harness Request waits though no Turn runs", () => {
    const now = {
      record: recordWith([openRequest]),
      setting: "send",
      whileTurnRuns: null,
    } as const;

    expect(sendingBy("Enter", now)).toEqual(mustWait);
  });

  it("is none while a Turn runs, or may, and the setting is not told, but to the queue where it can only wait; with no Turn both keys send", () => {
    const setting = null;
    const mayGoIn = { enter: null, offersBoth: true } as const;
    const canOnlyWait = { enter: "queue", offersBoth: false } as const;

    expect(bothKeys({ record, setting, whileTurnRuns: mayGoIn })).toEqual([null, null]);
    expect(bothKeys({ record, setting, whileTurnRuns: canOnlyWait })).toEqual([
      toTheQueue,
      toTheQueue,
    ]);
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
