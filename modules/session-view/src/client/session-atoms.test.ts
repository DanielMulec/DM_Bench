import { nothingUnsent, WindowClient } from "@dm-bench/core/client";
import type { UnsentDraft } from "@dm-bench/core/client";
import {
  ChangedTurns,
  HarnessDeclarations,
  HostId,
  ImageId,
  ProjectId,
  QueuedMessage,
  QueuedMessageId,
  Session,
  SessionId,
  SessionItem,
  SessionItemId,
  SessionQueue,
  SessionSettings,
  SettingsOfSession,
  StoredImage,
  Turn,
  TurnConversation,
  TurnId,
  UserMessage,
  WholeSession,
  SendRefused,
} from "@dm-bench/core/shapes";
import type { SendNowOutcome, SessionUpdate } from "@dm-bench/core/shapes";
import { tellItWentOut } from "@dm-bench/core/test-went-out";
import {
  Clock,
  DateTime,
  Deferred,
  Effect,
  Layer,
  ManagedRuntime,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { makeSessionAtoms } from "./session-atoms.ts";

const session = { hostId: HostId.make("a-host"), sessionId: SessionId.make("a-session") };
const image = StoredImage.make({
  id: ImageId.make("00000000-0000-4000-8000-000000000001"),
  type: "image/png",
  size: 12,
});

const lost = new RpcClientError.RpcClientError({
  reason: new Socket.SocketCloseError({ code: 1006 }),
});

const sessionHolding = (held: Partial<Pick<WholeSession, "items" | "queue" | "turns">>) =>
  new WholeSession({
    session: new Session({
      id: session.sessionId,
      projectId: ProjectId.make("a-project"),
      newestChange: 1,
      changedAt: DateTime.makeUnsafe(0),
    }),
    items: [],
    turns: [],
    ...held,
  });

const queuedMessage = (id: QueuedMessageId) =>
  new QueuedMessage({
    id,
    text: "Hello",
    images: [],
    sentBy: "window",
    waitsForBackgroundTasks: false,
  });

const messageItem = (id: string, queuedAs: QueuedMessageId | null = null) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId: null,
    closing: "completed",
    position: 0,
    subagent: null,
    content: new UserMessage({ text: "Hello", sentBy: "window", queuedAs }),
  });

const followedStream = <A>() => {
  const openings: Array<Queue.Queue<A, RpcClientError.RpcClientError>> = [];
  let openNow = 0;
  return {
    openings,
    openNow: () => openNow,
    lose: () =>
      Effect.runPromise(Queue.fail(openings.at(-1) ?? expect.fail("Nothing is open."), lost)),
    stream: Stream.unwrap(
      Effect.gen(function* () {
        const told = yield* Queue.unbounded<A, RpcClientError.RpcClientError>();
        openings.push(told);
        openNow += 1;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            openNow -= 1;
          }),
        );
        return Stream.fromQueue(told);
      }),
    ),
  };
};

const windowReading = () => {
  const kept = Deferred.makeUnsafe<UnsentDraft>();
  const cleared: Array<string> = [];
  const edits: Array<unknown> = [];
  const sent: Array<{ readonly itemId: string }> = [];
  const connectionOpen = Effect.runSync(SubscriptionRef.make(true));
  const updates = Effect.runSync(Queue.unbounded<SessionUpdate>());
  const answered: Effect.Effect<void, RpcClientError.RpcClientError> = Effect.void;
  const answeredMessage: Effect.Effect<void, RpcClientError.RpcClientError | SendRefused> =
    answered;
  const sentNow: Effect.Effect<SendNowOutcome, SendRefused> = Effect.succeed("sent");
  const answer = { next: answeredMessage, stop: answered, resume: answered, now: sentNow };
  const resumed: Array<{ readonly requestId: string }> = [];
  const settings = followedStream<SettingsOfSession>();
  const changedTurns = followedStream<ChangedTurns>();
  const window: WindowClient["Service"] = Object.assign(Object.create(null), {
    unsent: {
      kept: () => Deferred.await(kept),
      hydrated: Effect.asVoid(Deferred.await(kept)),
      keep: () => undefined,
      handBack: () => undefined,
      draftsOf: () => Effect.succeed([]),
      clear: (ref: { readonly sessionId: string }) => cleared.push(ref.sessionId),
    },
    connection: Effect.succeed({
      client: {
        SendMessage: (message: { readonly itemId: string }) =>
          Effect.suspend(() => {
            sent.push(message);
            return Effect.andThen(tellItWentOut, answer.next);
          }),
        EditQueuedMessage: (edit: unknown) =>
          Effect.sync(() => {
            edits.push(edit);
            return "changed" as const;
          }),
        OpenSession: () => Stream.fromQueue(updates),
        OpenSessionSettings: () => settings.stream,
        OpenChangedTurns: () => changedTurns.stream,
        StopTurn: () => answer.stop,
        ResumeQueue: (asked: { readonly requestId: string }) =>
          Effect.suspend(() => {
            resumed.push(asked);
            return Effect.andThen(tellItWentOut, answer.resume);
          }),
        SendQueuedNow: () => Effect.andThen(tellItWentOut, answer.now),
      },
      connectionOpen,
    }),
  });
  return {
    answer,
    changedTurns,
    cleared,
    connectionOpen,
    edits,
    kept,
    layer: Layer.succeed(WindowClient)(window),
    resumed,
    sent,
    settings,
    updates,
  };
};

const onAClock = () => {
  const window = windowReading();
  Deferred.doneUnsafe(window.kept, Effect.succeed(nothingUnsent));
  const clock = ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" }));
  const onTheClock = Layer.succeed(Clock.Clock)(clock.runSync(Clock.Clock));
  const atoms = makeSessionAtoms(Atom.runtime(Layer.merge(window.layer, onTheClock)))(session);
  const registry = AtomRegistry.make();
  onTestFinished(async () => {
    registry.dispose();
    await clock.dispose();
  });
  const connection = (open: boolean) =>
    Effect.runSync(SubscriptionRef.set(window.connectionOpen, open));
  return {
    ...window,
    atoms,
    registry,
    connection,
    loses: Effect.andThen(
      Effect.sync(() => connection(false)),
      Effect.fail(lost),
    ),
    waitingForTheConnection: () => window.connectionOpen.pubsub.subscribers.size,
    pass: (seconds: number) => clock.runPromise(TestClock.adjust(`${seconds} seconds`)),
  };
};

const sentThreeTimes = async (atLast: ReturnType<typeof onAClock>["answer"]["next"]) => {
  const window = onAClock();
  const { answer, atoms, connection, loses, pass, registry, sent } = window;
  const shownAs: Array<"on its way" | "ordinary" | "gone"> = [];
  registry.subscribe(atoms.pending, ([message]) => {
    const answered = message?.unanswered === undefined ? "on its way" : "ordinary";
    shownAs.push(message === undefined ? "gone" : answered);
  });
  registry.mount(atoms.send);
  registry.set(atoms.draft, "Hello");
  answer.next = loses;
  await expect
    .poll(() => {
      registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });
      return sent.length;
    })
    .toBe(1);
  for (const times of [2, 3]) {
    await expect.poll(window.waitingForTheConnection).toBe(1);
    await pass(35);
    answer.next = times === 3 ? atLast : loses;
    connection(true);
    await expect.poll(() => sent.length).toBe(times);
  }
  return { ...window, shownAs };
};

describe("sending a Session's message", () => {
  it("does nothing until the kept draft is read, and then takes the image kept with it", async () => {
    const { cleared, kept, layer, sent } = windowReading();
    const atoms = makeSessionAtoms(Atom.runtime(layer))(session);
    const registry = AtomRegistry.make();
    onTestFinished(() => {
      registry.dispose();
      Deferred.doneUnsafe(kept, Effect.succeed(nothingUnsent));
    });
    registry.mount(atoms.send);
    registry.set(atoms.draft, "Typed meanwhile");

    registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });
    await expect.poll(() => registry.get(atoms.send)._tag).toBe("Success");

    expect({ cleared, sent }).toEqual({ cleared: [], sent: [] });
    expect(registry.get(atoms.draft)).toBe("Typed meanwhile");
    expect(registry.get(atoms.pending)).toEqual([]);

    Deferred.doneUnsafe(
      kept,
      Effect.succeed({ ...nothingUnsent, images: [{ image, name: "circle.png" }] }),
    );
    await expect.poll(() => registry.get(atoms.attached)).toHaveLength(1);
    registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });

    await expect
      .poll(() => sent)
      .toEqual([
        expect.objectContaining({ text: "Typed meanwhile", images: [image.id], queue: false }),
      ]);
    expect(cleared).toEqual([session.sessionId]);
    expect(registry.get(atoms.draft)).toBe("");
  });

  it.each([
    {
      as: "as a Session Item",
      heldAs: (id: string) => sessionHolding({ items: [messageItem(id)] }),
    },
    {
      as: "in the queue",
      heldAs: (id: string) =>
        sessionHolding({
          queue: new SessionQueue({
            held: false,
            messages: [queuedMessage(QueuedMessageId.make(id))],
          }),
        }),
    },
    {
      as: "as the Session Item it became after it waited in the queue",
      heldAs: (id: string) =>
        sessionHolding({ items: [messageItem("by-the-host", QueuedMessageId.make(id))] }),
    },
  ])(
    "does not send again a message that went out and waits for the connection once the Session Record shows it $as",
    async ({ heldAs }) => {
      const window = onAClock();
      const { answer, atoms, connection, loses, pass, registry, sent, updates } = window;
      const { waitingForTheConnection } = window;
      registry.mount(atoms.send);
      registry.set(atoms.draft, "Hello");
      const isLost = Deferred.makeUnsafe<void>();
      answer.next = Effect.andThen(Deferred.await(isLost), loses);
      await expect
        .poll(() => {
          registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });
          return sent.length;
        })
        .toBe(1);
      expect(waitingForTheConnection()).toBe(0);
      Deferred.doneUnsafe(isLost, Effect.void);
      await expect.poll(waitingForTheConnection).toBe(1);
      await pass(30);
      expect(registry.get(atoms.pending)).toHaveLength(1);
      expect(registry.get(atoms.send).waiting).toBe(true);
      expect(waitingForTheConnection()).toBe(1);
      expect(sent).toHaveLength(1);

      Queue.offerUnsafe(updates, heldAs(sent[0]?.itemId ?? "none"));
      await expect.poll(() => registry.get(atoms.send).waiting).toBe(false);
      answer.next = Effect.void;
      connection(true);
      await pass(30);

      expect(registry.get(atoms.send)._tag).toBe("Success");
      expect(sent).toHaveLength(1);
      expect(registry.get(atoms.notSent)).toBeUndefined();
      expect(registry.get(atoms.draft)).toBe("");
    },
  );

  it("is on its way until the Host refuses it as it goes out for the third time, over 30 s after each loss, and is back in the box then", async () => {
    const refused = new SendRefused({ reason: "noHarness", message: "No Harness." });

    const { atoms, registry, shownAs } = await sentThreeTimes(Effect.fail(refused));

    await expect.poll(() => registry.get(atoms.draft)).toBe("Hello");
    expect(shownAs).toEqual(["on its way", "gone"]);
    expect(registry.get(atoms.notSent)).toMatchObject({ _tag: "Refused", reason: "noHarness" });
  });

  it("is an ordinary message once it went out for the third time and 30 s passed without an answer", async () => {
    const { atoms, pass, registry, shownAs } = await sentThreeTimes(Effect.never);
    expect(shownAs).toEqual(["on its way"]);

    await pass(30);

    await expect.poll(() => shownAs).toEqual(["on its way", "ordinary"]);
    expect(registry.get(atoms.draft)).toBe("");
  });
});

const queued = QueuedMessageId.make("00000000-0000-4000-8000-000000000003");

describe("Send now that the Host refuses", () => {
  it.each([
    { what: "was removed", items: [], told: "notQueued" },
    { what: "was sent", items: [messageItem("by-the-host", queued)], told: "alreadySent" },
  ])("says $told where the message $what meanwhile", async ({ items, told }) => {
    const { answer, atoms, registry, updates } = onAClock();
    answer.now = Effect.fail(new SendRefused({ reason: "noHarness", message: "No Harness." }));
    registry.mount(atoms.record);
    registry.mount(atoms.queue.sendNow);
    Queue.offerUnsafe(updates, sessionHolding({ items }));
    await expect.poll(() => registry.get(atoms.record)._tag).toBe("Success");

    registry.set(atoms.queue.sendNow, queued);

    await expect.poll(() => registry.get(atoms.queue.notice)).toBe(told);
    expect(registry.get(atoms.notSent)).toBeUndefined();
  });
});

const settingsAt = (revision: number) =>
  new SettingsOfSession({
    settings: new SessionSettings({ permissionMode: "askForApproval", plan: false }),
    declared: new HarnessDeclarations({ permissionModes: [], plan: true }),
    revision,
  });

const changedIn = (notARepository: boolean) => new ChangedTurns({ turns: [], notARepository });

const settingsAndChangesFollowed = async () => {
  const window = onAClock();
  const { atoms, changedTurns, registry, settings } = window;
  const closes = {
    settings: registry.mount(atoms.settings),
    changedTurns: registry.mount(atoms.changedTurns),
  };
  await expect.poll(() => [settings.openings.length, changedTurns.openings.length]).toEqual([1, 1]);
  const loseBoth = async () => {
    await settings.lose();
    await changedTurns.lose();
    await expect.poll(() => [settings.openNow(), changedTurns.openNow()]).toEqual([0, 0]);
  };
  const shown = () => ({
    settings: AsyncResult.getOrElse(registry.get(atoms.settings), () => undefined),
    changedTurns: AsyncResult.getOrElse(registry.get(atoms.changedTurns), () => undefined),
  });
  return { ...window, closes, loseBoth, shown };
};

describe("what a Session is set to and its Turns that changed files", () => {
  it("stay as last told while the connection is lost, and are followed again, each once, when it is back", async () => {
    const { changedTurns, loseBoth, pass, settings, shown } = await settingsAndChangesFollowed();
    const first = { settings: settingsAt(1), changedTurns: changedIn(false) };
    Queue.offerUnsafe(settings.openings[0] ?? expect.fail(), first.settings);
    Queue.offerUnsafe(changedTurns.openings[0] ?? expect.fail(), first.changedTurns);
    await expect.poll(shown).toEqual(first);

    for (const times of [2, 3]) {
      await loseBoth();
      expect(shown()).toEqual(first);
      await expect
        .poll(async () => {
          await pass(1);
          return [settings.openings.length, changedTurns.openings.length];
        })
        .toEqual([times, times]);
      expect([settings.openNow(), changedTurns.openNow()]).toEqual([1, 1]);
    }

    const later = { settings: settingsAt(2), changedTurns: changedIn(true) };
    Queue.offerUnsafe(settings.openings[2] ?? expect.fail(), later.settings);
    Queue.offerUnsafe(changedTurns.openings[2] ?? expect.fail(), later.changedTurns);
    await expect.poll(shown).toEqual(later);
  });

  it.each(["settings", "changedTurns"] as const)(
    "are not opened again where the view let go of its %s while the connection was lost, and closed where it does while they are open",
    async (left) => {
      const { closes, loseBoth, pass, ...window } = await settingsAndChangesFollowed();
      const other = left === "settings" ? "changedTurns" : "settings";
      await loseBoth();

      closes[left]();
      await expect.poll(() => window.registry.getNodes().has(window.atoms[left])).toBe(false);
      await expect
        .poll(async () => {
          await pass(1);
          return window[other].openings.length;
        })
        .toBe(2);

      expect(window[left].openings).toHaveLength(1);
      closes[other]();
      await expect.poll(window[other].openNow).toBe(0);
      await pass(5);
      expect(window[other].openings).toHaveLength(2);
    },
  );
});

const behindIt = QueuedMessageId.make("00000000-0000-4000-8000-000000000004");

const holdingQueue = (
  waiting: ReadonlyArray<QueuedMessageId>,
  items: ReadonlyArray<SessionItem> = [],
) =>
  sessionHolding({
    items,
    queue: new SessionQueue({ held: false, messages: waiting.map(queuedMessage) }),
  });

const waitingInTheView = async () => {
  const window = onAClock();
  const { answer, atoms, registry, updates } = window;
  answer.now = Effect.succeed("waitsInFront");
  registry.mount(atoms.queue.followQueue);
  registry.mount(atoms.queue.sendNow);
  registry.mount(atoms.record);
  const holds = async (...held: Parameters<typeof holdingQueue>) => {
    const whole = holdingQueue(...held);
    Queue.offerUnsafe(updates, whole);
    await expect
      .poll(() => AsyncResult.getOrElse(registry.get(atoms.record), () => undefined)?.queue)
      .toBe(whole.queue);
  };
  await holds([behindIt, queued]);
  return { ...window, holds, told: () => registry.get(atoms.queue.notice) };
};

describe("the notice that a Queued Message moved to the front", () => {
  it.each([
    { how: "ran", waiting: [behindIt], items: [messageItem("by-the-host", queued)] },
    { how: "was removed", waiting: [behindIt], items: [] },
    { how: "was the last one to leave", waiting: [], items: [] },
  ])("stays while that message waits, and goes once it $how", async ({ items, waiting }) => {
    const { atoms, holds, registry, told } = await waitingInTheView();
    registry.set(atoms.queue.sendNow, queued);
    await expect.poll(told).toBe("waitsInFront");

    await holds([queued, behindIt]);
    expect(told()).toBe("waitsInFront");
    await holds([queued]);
    expect(told()).toBe("waitsInFront");
    await holds(waiting, items);

    expect(told()).toBeUndefined();
  });

  it.each([
    { beside: "no other notice", other: undefined },
    { beside: "another notice, which stays", other: "alreadySent" },
  ] as const)(
    "is never told where the message left the queue before the Host's answer came, beside $beside",
    async ({ other }) => {
      const { answer, atoms, holds, registry, told } = await waitingInTheView();
      const answers = Deferred.makeUnsafe<void>();
      answer.now = Effect.as(Deferred.await(answers), "waitsInFront");
      registry.set(atoms.queue.sendNow, queued);
      await expect.poll(() => registry.get(atoms.queue.busy).has(queued)).toBe(true);
      await holds([behindIt]);
      registry.set(atoms.queue.notice, other);
      const toldSince: Array<unknown> = [];
      registry.subscribe(atoms.queue.notice, (notice) => toldSince.push(notice));

      Deferred.doneUnsafe(answers, Effect.void);

      await expect.poll(() => registry.get(atoms.queue.busy).has(queued)).toBe(false);
      expect(toldSince).toEqual([]);
      expect(told()).toBe(other);
    },
  );

  it("leaves another notice that took its place as the message goes", async () => {
    const { atoms, holds, registry, told } = await waitingInTheView();
    registry.set(atoms.queue.sendNow, queued);
    await expect.poll(told).toBe("waitsInFront");
    registry.set(atoms.queue.notice, "alreadySent");

    await holds([behindIt]);

    expect(told()).toBe("alreadySent");
  });
});

const resumedAndLost = async () => {
  const window = onAClock();
  const { answer, atoms, loses, registry, resumed } = window;
  const { resume, wholeIsBusy } = atoms.queue;
  registry.mount(resume);
  registry.mount(wholeIsBusy);
  const notResumed: Array<string> = [];
  const press = (name: string) =>
    registry.set(resume, { onNotResumed: ({ _tag }) => notResumed.push(`${name}: ${_tag}`) });
  answer.resume = loses;
  press("first");
  await expect.poll(window.waitingForTheConnection).toBe(1);
  expect(resumed).toHaveLength(1);
  return { ...window, isBusy: () => registry.get(wholeIsBusy), notResumed, press };
};

describe("a Resume that went out and whose connection was lost", () => {
  it("holds the whole queue for 30 s and no longer, and the next one says at once that there is no connection", async () => {
    const { answer, connection, isBusy, notResumed, pass, press, resumed } = await resumedAndLost();
    await pass(29);
    expect(isBusy()).toBe(true);
    await pass(1);
    await expect.poll(isBusy).toBe(false);

    press("second");

    await expect.poll(() => notResumed).toEqual(["second: NotReached"]);
    expect(isBusy()).toBe(false);
    answer.resume = Effect.void;
    connection(true);
    await expect.poll(() => resumed).toHaveLength(2);
    expect(resumed[1]).toEqual(resumed[0]);
    expect(notResumed).toEqual(["second: NotReached"]);
  });

  it("does not free the whole queue as it is answered at last, once a later one holds it", async () => {
    const { answer, atoms, connection, isBusy, pass, press, registry, resumed } =
      await resumedAndLost();
    await pass(30);
    await expect.poll(isBusy).toBe(false);
    const [first, second] = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
    answer.resume = Deferred.await(first);
    connection(true);
    await expect.poll(() => resumed).toHaveLength(2);
    answer.resume = Deferred.await(second);
    press("second");
    await expect.poll(() => resumed).toHaveLength(3);

    Deferred.doneUnsafe(first, Effect.void);
    await pass(0);

    expect(isBusy()).toBe(true);
    Deferred.doneUnsafe(second, Effect.void);
    await expect.poll(isBusy).toBe(false);
    await expect.poll(() => registry.get(atoms.queue.resume)._tag).toBe("Success");
  });
});

describe("saving the edit of a Queued Message", () => {
  it("does nothing while an image is on its way into the edit, and takes the image once it is stored", async () => {
    const { edits, kept, layer } = windowReading();
    Deferred.doneUnsafe(kept, Effect.succeed(nothingUnsent));
    const { queue } = makeSessionAtoms(Atom.runtime(layer))(session);
    const registry = AtomRegistry.make();
    onTestFinished(() => registry.dispose());
    const id = QueuedMessageId.make("00000000-0000-4000-8000-000000000002");
    const edit = queue.editOf(id);
    registry.mount(queue.saveEdit);
    registry.mount(edit.settling);
    registry.set(queue.beginEdit, { id, unsent: { text: "As sent.", images: [] } });
    await expect.poll(() => registry.get(queue.editing)).toBe(id);
    await expect.poll(() => registry.get(edit.settling)).toBe(false);
    const onItsWay = { key: "one", name: "circle.png", size: 12, preview: null };
    registry.set(edit.attached, [{ ...onItsWay, state: { _tag: "Uploading" } }]);

    registry.set(queue.saveEdit, undefined);
    await expect.poll(() => registry.get(queue.saveEdit)._tag).toBe("Success");

    expect(edits).toEqual([]);
    expect(registry.get(queue.editing)).toBe(id);
    registry.set(edit.attached, [{ ...onItsWay, state: { _tag: "Stored", image } }]);
    registry.set(queue.saveEdit, undefined);
    await expect.poll(() => registry.get(queue.editing)).toBeNull();
    expect(edits).toEqual([
      { sessionId: session.sessionId, messageId: id, text: "As sent.", images: [image.id] },
    ]);
  });
});

const running = new Turn({
  id: TurnId.make("a-turn"),
  conversation: new TurnConversation({ id: "one", harness: "a-harness", conversationId: null }),
  startedAt: DateTime.makeUnsafe(0),
  end: null,
  usage: null,
});

const whileItRuns = async () => {
  const { answer, kept, layer, updates } = windowReading();
  const atoms = makeSessionAtoms(Atom.runtime(layer))(session);
  const registry = AtomRegistry.make();
  onTestFinished(() => {
    registry.dispose();
    Deferred.doneUnsafe(kept, Effect.succeed(nothingUnsent));
  });
  registry.mount(atoms.stop);
  registry.mount(atoms.record);
  Queue.offerUnsafe(updates, sessionHolding({ turns: [running] }));
  await expect.poll(() => registry.get(atoms.record)._tag).toBe("Success");
  const press = async () => {
    const asked = Deferred.makeUnsafe<void>();
    const fails = Deferred.makeUnsafe<void>();
    answer.stop = Deferred.succeed(asked, undefined).pipe(
      Effect.andThen(Deferred.await(fails)),
      Effect.andThen(Effect.fail(lost)),
    );
    registry.set(atoms.stop, undefined);
    await Effect.runPromise(Deferred.await(asked));
    return () => Deferred.doneUnsafe(fails, Effect.void);
  };
  return { atoms, press, registry, stopAskedOf: () => registry.get(atoms.stopAsked)?.turnId };
};

describe("the stop of a Session's Turn", () => {
  it("is known for the Turn from its press on, and no longer once the Host did not take it", async () => {
    const { press, stopAskedOf } = await whileItRuns();

    const fail = await press();

    expect(stopAskedOf()).toBe(running.id);
    fail();
    await expect.poll(stopAskedOf).toBeUndefined();
  });

  it("is known for the Turn while a second press waits for its answer, though the first one failed", async () => {
    const { atoms, press, registry, stopAskedOf } = await whileItRuns();
    const failFirst = await press();
    const failSecond = await press();

    failFirst();
    await expect.poll(() => registry.get(atoms.stop)._tag).toBe("Failure");

    expect(stopAskedOf()).toBe(running.id);
    failSecond();
    await expect.poll(stopAskedOf).toBeUndefined();
  });
});
