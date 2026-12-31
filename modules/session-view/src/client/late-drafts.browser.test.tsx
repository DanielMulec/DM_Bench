/**
 * A Session's message box and the edit of its Queued Message, open while the Window's IndexedDB, in
 * real Chromium, takes longer than 10 s to read what was kept. Each page has a clock the test moves.
 */
import { WindowClient } from "@dm-bench/core/client";
import type { UnsentDraft } from "@dm-bench/core/client";
import {
  HostId,
  ImageId,
  ProjectId,
  QueuedMessage,
  QueuedMessageId,
  Session,
  SessionId,
  SessionQueue,
  StoredImage,
  WholeSession,
} from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import {
  draftsKept,
  holdDatabase,
  settled,
  UnsentDrafts,
  unsentStorage,
} from "@dm-bench/core/test-unsent";
import { tellItWentOut } from "@dm-bench/core/test-went-out";
import {
  Clock,
  DateTime,
  Effect,
  Layer,
  ManagedRuntime,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { makeSessionAtoms } from "./session-atoms.ts";
import { attachedAgain, keptImagesOf } from "./unsent-message.ts";

const ref = { hostId: HostId.make("a-host"), sessionId: SessionId.make("a-session") };
const circle = {
  name: "circle.png",
  image: StoredImage.make({
    id: ImageId.make("00000000-0000-4000-8000-000000000001"),
    type: "image/png",
    size: 12,
  }),
};
const queued = QueuedMessageId.make("00000000-0000-4000-8000-000000000002");
const asQueued: UnsentDraft = { text: "As queued.", images: [] };

const sessionWith = (waiting: ReadonlyArray<QueuedMessageId>) =>
  new WholeSession({
    session: new Session({
      id: ref.sessionId,
      projectId: ProjectId.make("a-project"),
      newestChange: 1,
      changedAt: DateTime.makeUnsafe(0),
    }),
    items: [],
    turns: [],
    queue: new SessionQueue({
      held: true,
      messages: waiting.map(
        (id) =>
          new QueuedMessage({
            id,
            text: asQueued.text,
            images: [],
            sentBy: "window",
            waitsForBackgroundTasks: false,
          }),
      ),
    }),
  });

const teardown: Array<() => Promise<void>> = [];

const openPage = async (waiting: ReadonlyArray<QueuedMessageId> = []) => {
  const clock = ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" }));
  const onTheClock = Layer.succeed(Clock.Clock)(clock.runSync(Clock.Clock));
  const updates = Effect.runSync(Queue.unbounded<SessionUpdate>());
  const connectionOpen = Effect.runSync(SubscriptionRef.make(true));
  const sent: Array<unknown> = [];
  const client = {
    SendMessage: (message: unknown) =>
      Effect.andThen(
        Effect.sync(() => sent.push(message)),
        tellItWentOut,
      ),
    OpenSession: () => Stream.fromQueue(updates),
  };
  const window = Layer.effect(WindowClient)(
    Effect.gen(function* () {
      const service: WindowClient["Service"] = Object.assign(Object.create(null), {
        unsent: yield* UnsentDrafts,
        connection: Effect.succeed({ client, connectionOpen }),
      });
      return service;
    }),
  ).pipe(Layer.provide(Layer.fresh(UnsentDrafts.browser)), Layer.provideMerge(onTheClock));
  const atoms = makeSessionAtoms(Atom.runtime(window))(ref);
  const registry = AtomRegistry.make();
  const leave = async () => {
    registry.dispose();
    await clock.dispose();
  };
  teardown.push(leave);
  for (const one of [atoms.record, atoms.persistDraft, atoms.settling, atoms.send]) {
    registry.mount(one);
  }
  registry.mount(atoms.queue.followQueue);
  registry.mount(atoms.queue.beginEdit);
  registry.mount(atoms.queue.cancelEdit);
  Queue.offerUnsafe(updates, sessionWith(waiting));
  await expect.poll(() => registry.get(atoms.record)._tag).toBe("Success");
  return {
    atoms,
    registry,
    sent,
    leave,
    boxIsReady: () => !registry.get(atoms.settling),
    inTheBox: (): UnsentDraft => ({
      text: registry.get(atoms.draft),
      images: keptImagesOf(registry.get(atoms.attached)),
    }),
    pass: (millis: number) => clock.runPromise(TestClock.adjust(millis)),
  };
};

const draftsInStorage = async () => (await draftsKept()).map(({ draft }) => draft);

/** Loads the page on a storage that is not read within 10 s, and gives what lets it be read. */
const openPageThatReadsForLong = async (waiting?: ReadonlyArray<QueuedMessageId>) => {
  const release = await holdDatabase();
  teardown.push(release);
  const page = await openPage(waiting);
  await page.pass(9999);
  expect(page.boxIsReady()).toBe(false);
  await page.pass(1);
  await expect.poll(page.boxIsReady).toBe(true);
  expect(page.inTheBox()).toEqual({ text: "", images: [] });
  return { ...page, release };
};

type Page = Awaited<ReturnType<typeof openPage>>;

const untilWritten = ({ pass }: Pick<Page, "pass">, drafts: ReadonlyArray<UnsentDraft>) =>
  expect
    .poll(async () => {
      await pass(250);
      return draftsInStorage();
    })
    .toEqual(drafts);

const inTheBoxOnly = { text: "In the box", images: [] };

afterEach(async () => {
  const ended = await Promise.allSettled(teardown.splice(0).map((end) => end()));
  localStorage.clear();
  await settled(indexedDB.deleteDatabase(unsentStorage.database));
  expect(ended.filter(({ status }) => status === "rejected")).toEqual([]);
});

describe("a message box open since before its draft was read, after more than 10 s", () => {
  const kept = { text: "Kept", images: [circle] };

  const boxOfOneKept = async () => {
    const first = await openPage();
    await expect.poll(first.boxIsReady).toBe(true);
    first.registry.set(first.atoms.draft, kept.text);
    first.registry.set(first.atoms.attached, attachedAgain(kept));
    await untilWritten(first, [kept]);
    await first.leave();
    return openPageThatReadsForLong();
  };
  interface Meanwhile {
    readonly what: string;
    readonly act: (page: Awaited<ReturnType<typeof boxOfOneKept>>) => Promise<void> | void;
    readonly then: UnsentDraft;
  }

  it.each<Meanwhile>([
    { what: "nothing was done", act: () => {}, then: kept },
    {
      what: "text was typed",
      act: ({ atoms, registry }) => registry.set(atoms.draft, "Typed"),
      then: { ...kept, text: "Typed" },
    },
    {
      what: "text was typed and removed again",
      act: ({ atoms, registry }) => {
        registry.set(atoms.draft, "Typed");
        registry.set(atoms.draft, "");
      },
      then: { ...kept, text: "" },
    },
    {
      what: "a file was picked and refused",
      act: async ({ atoms, registry }) => {
        registry.mount(atoms.attach);
        registry.set(atoms.attach, [new File(["Words"], "words.txt")]);
        await expect.poll(() => registry.get(atoms.refusedFiles)).toHaveLength(1);
      },
      then: kept,
    },
  ])("gets what it was not given meanwhile, where $what", async ({ act, then }) => {
    const page = await boxOfOneKept();
    await act(page);

    await page.release();

    await expect.poll(page.inTheBox).toEqual(then);
    await untilWritten(page, [then]);
    page.registry.set(page.atoms.draft, "Sent");
    page.registry.set(page.atoms.send, { chosen: "send", goesTo: "conversation" });
    await expect
      .poll(() => page.sent)
      .toEqual([expect.objectContaining({ text: "Sent", images: [circle.image.id] })]);
    expect(page.inTheBox()).toEqual({ text: "", images: [] });
    await expect.poll(draftsInStorage).toEqual([]);
  });

  it("stays empty where its message was sent before the draft was read, also on the next page", async () => {
    const { atoms, inTheBox, leave, registry, release, sent } = await boxOfOneKept();
    registry.set(atoms.draft, "Sent");
    registry.set(atoms.send, { chosen: "send", goesTo: "conversation" });
    await expect.poll(() => sent).toHaveLength(1);

    await release();

    await expect.poll(draftsInStorage).toEqual([]);
    expect(inTheBox()).toEqual({ text: "", images: [] });
    await leave();
    const next = await openPage();
    await expect.poll(next.boxIsReady).toBe(true);
    expect(next.inTheBox()).toEqual({ text: "", images: [] });
  });
});

describe("the edit of a Queued Message that was read only after more than 10 s", () => {
  const edited = { text: "Edited.", images: [], editedFrom: asQueued };

  const pageOfOneEdited = async (waiting: ReadonlyArray<QueuedMessageId>) => {
    const first = await openPage([queued]);
    const { atoms, registry } = first;
    await expect.poll(first.boxIsReady).toBe(true);
    const edit = atoms.queue.editOf(queued);
    registry.mount(edit.persistDraft);
    registry.set(atoms.queue.beginEdit, { id: queued, unsent: asQueued });
    await expect.poll(() => registry.get(atoms.queue.editing)).toBe(queued);
    registry.set(edit.draft, edited.text);
    await untilWritten(first, [edited]);
    await first.leave();
    const page = await openPageThatReadsForLong(waiting);
    expect(page.registry.get(page.atoms.queue.editing)).toBeNull();
    return page;
  };

  it("is open again with its text while its message waits", async () => {
    const { atoms, registry, release } = await pageOfOneEdited([queued]);

    await release();

    await expect.poll(() => registry.get(atoms.queue.editing)).toBe(queued);
    await expect.poll(() => registry.get(atoms.queue.editOf(queued).draft)).toBe(edited.text);
  });

  it("stays closed, and is kept for the next page, where its message waits no more", async () => {
    const page = await pageOfOneEdited([]);

    await page.release();

    page.registry.set(page.atoms.draft, inTheBoxOnly.text);
    await untilWritten(page, [inTheBoxOnly, edited]);
    expect(page.registry.get(page.atoms.queue.editing)).toBeNull();
  });

  it("stays closed where the message was edited anew and that was cancelled meanwhile", async () => {
    const page = await pageOfOneEdited([queued]);
    const { atoms, registry } = page;
    registry.set(atoms.queue.beginEdit, { id: queued, unsent: asQueued });
    await expect.poll(() => registry.get(atoms.queue.editing)).toBe(queued);
    registry.set(atoms.queue.cancelEdit, undefined);
    await expect.poll(() => registry.get(atoms.queue.editing)).toBeNull();

    await page.release();

    registry.set(atoms.draft, inTheBoxOnly.text);
    await untilWritten(page, [inTheBoxOnly]);
    expect(registry.get(atoms.queue.editing)).toBeNull();
  });
});
