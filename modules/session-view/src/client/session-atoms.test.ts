import { nothingUnsent, WindowClient } from "@dm-bench/core/client";
import type { UnsentDraft } from "@dm-bench/core/client";
import {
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
  StoredImage,
  Turn,
  TurnConversation,
  TurnId,
  UserMessage,
  WholeSession,
} from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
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
import { Atom, AtomRegistry } from "effect/reactivity";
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

/** A Window whose kept draft is told once the test says so, and what the Session's box asks of it. */
const windowReading = () => {
  const kept = Deferred.makeUnsafe<UnsentDraft>();
  const cleared: Array<string> = [];
  const edits: Array<unknown> = [];
  const sent: Array<{ readonly itemId: string }> = [];
  const connectionOpen = Effect.runSync(SubscriptionRef.make(true));
  const updates = Effect.runSync(Queue.unbounded<SessionUpdate>());
  const answered: Effect.Effect<void, RpcClientError.RpcClientError> = Effect.void;
  const answer = { next: answered, stop: answered };
  const window: WindowClient["Service"] = Object.assign(Object.create(null), {
    unsent: {
      kept: () => Deferred.await(kept),
      keep: () => undefined,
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
        StopTurn: () => answer.stop,
      },
      connectionOpen,
    }),
  });
  return {
    answer,
    cleared,
    connectionOpen,
    edits,
    kept,
    layer: Layer.succeed(WindowClient)(window),
    sent,
    updates,
  };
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
            messages: [
              new QueuedMessage({
                id: QueuedMessageId.make(id),
                text: "Hello",
                images: [],
                sentBy: "window",
                waitsForBackgroundTasks: false,
              }),
            ],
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
      const { answer, connectionOpen, kept, layer, sent, updates } = windowReading();
      Deferred.doneUnsafe(kept, Effect.succeed(nothingUnsent));
      const clock = ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" }));
      const onTheClock = Layer.succeed(Clock.Clock)(clock.runSync(Clock.Clock));
      const atoms = makeSessionAtoms(Atom.runtime(Layer.merge(layer, onTheClock)))(session);
      const registry = AtomRegistry.make();
      onTestFinished(async () => {
        registry.dispose();
        await clock.dispose();
      });
      registry.mount(atoms.send);
      registry.set(atoms.draft, "Hello");
      const loses = Deferred.makeUnsafe<void>();
      answer.next = Deferred.await(loses).pipe(
        Effect.andThen(SubscriptionRef.set(connectionOpen, false)),
        Effect.andThen(Effect.fail(lost)),
      );
      // Nothing is sent before the kept draft is read.
      await expect
        .poll(() => {
          registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });
          return sent.length;
        })
        .toBe(1);
      const waitingForTheConnection = () => connectionOpen.pubsub.subscribers.size;
      expect(waitingForTheConnection()).toBe(0);
      Deferred.doneUnsafe(loses, Effect.void);
      await expect.poll(waitingForTheConnection).toBe(1);
      // Only a message that went out is an ordinary one after 30 s: one that never did is handed back.
      await clock.runPromise(TestClock.adjust("30 seconds"));
      await expect.poll(() => registry.get(atoms.pending)[0]?.unanswered).toBeDefined();
      expect(registry.get(atoms.send).waiting).toBe(true);
      expect(waitingForTheConnection()).toBe(1);
      expect(sent).toHaveLength(1);

      Queue.offerUnsafe(updates, heldAs(sent[0]?.itemId ?? "none"));
      await expect.poll(() => registry.get(atoms.send).waiting).toBe(false);
      answer.next = Effect.void;
      Effect.runSync(SubscriptionRef.set(connectionOpen, true));
      await clock.runPromise(TestClock.adjust("30 seconds"));

      expect(registry.get(atoms.send)._tag).toBe("Success");
      expect(sent).toHaveLength(1);
      expect(registry.get(atoms.notSent)).toBeUndefined();
      expect(registry.get(atoms.draft)).toBe("");
    },
  );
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

/** A Session whose Turn runs, in a Window that can press Stop. */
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
  /** Presses Stop, and gives what has the Host's answer to that press fail. */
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
