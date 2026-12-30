import { askAgainOnceBack, WindowClient, withHandedBack } from "@dm-bench/core/client";
import type { DraftRef, HeldRecord } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { RefusedFor, SendRefusal, StoredImage, Turn } from "@dm-bench/core/shapes";
import { Effect, Option, Stream, SubscriptionRef } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import type { AttachedImage, AttachedAtoms } from "./attached-images.ts";
import { notCarriedOutOf } from "./not-carried-out.ts";
import type { NotCarriedOut, SharedRequestFailure } from "./not-carried-out.ts";
import { openTurnOf, unansweredFromNow, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";
import { keptImagesOf } from "./unsent-message.ts";

/**
 * A refused message keeps whether the running Turn's Permission Mode was not known as the refusal
 * arrived, so what the Window says of it does not change once the Turn ends (#94).
 */
export type NotSent =
  | {
      readonly _tag: "Refused";
      readonly reason: SendRefusal;
      /** The refusal in the Host's words. */
      readonly detail: string;
      readonly turnModeUnknown: boolean;
      readonly refusedFor: RefusedFor | undefined;
    }
  | NotCarriedOut;

const notReached: NotSent = {
  _tag: "NotReached",
  detail: "The message was not put on the connection to the Host.",
};

const notSentOf = (
  failure:
    | {
        readonly _tag: "SendRefused";
        readonly reason: SendRefusal;
        readonly message: string;
        readonly refusedFor?: RefusedFor;
      }
    | SharedRequestFailure,
  openTurn: Turn | undefined,
): NotSent =>
  failure._tag === "SendRefused"
    ? {
        _tag: "Refused",
        reason: failure.reason,
        detail: failure.message,
        turnModeUnknown: openTurn?.permissionMode === null,
        refusedFor: failure.refusedFor,
      }
    : notCarriedOutOf(failure);

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

/** How a message is sent while a Turn runs, or while this page takes one to. */
export interface Queueing {
  /** Whether the user chose to queue it. */
  readonly chosen: boolean;
  /** Whether it will wait as a Queued Message, chosen or not, as far as this page can tell. */
  readonly queued: boolean;
}

interface MessageBoxAtoms {
  readonly draft: Atom.Writable<string>;
  readonly attached: Atom.Writable<ReadonlyArray<AttachedImage>>;
  readonly attachedAtoms: AttachedAtoms;
  readonly imagesToSend: Atom.Atom<Option.Option<ReadonlyArray<StoredImage>>>;
}

interface SendingAtoms {
  /** Keeps a message sent from this page also once the Host saved it, but not one handed back. */
  readonly pending: Atom.Writable<ReadonlyArray<PendingMessage>>;
  readonly notSent: Atom.Writable<NotSent | undefined>;
  readonly send: Atom.AtomResultFn<Queueing, void>;
}

export const makeSendingAtoms = (
  runtime: Atom.AtomRuntime<WindowClient>,
  box: DraftRef,
  record: Atom.Atom<AsyncResult.AsyncResult<HeldRecord, unknown>>,
  { attached, attachedAtoms, draft, imagesToSend }: MessageBoxAtoms,
): SendingAtoms => {
  const pending = Atom.keepAlive(Atom.make<ReadonlyArray<PendingMessage>>([]));
  const notSent = Atom.keepAlive(Atom.make<NotSent | undefined>(undefined));

  const heldRecord = (registry: AtomRegistry.AtomRegistry) =>
    AsyncResult.getOrElse(registry.get(record), () => undefined);

  const leaveUnanswered = (registry: AtomRegistry.AtomRegistry, id: SessionItemId) =>
    Effect.sync(() =>
      registry.set(
        pending,
        registry
          .get(pending)
          .map((message) =>
            message.id === id ? unansweredFromNow(heldRecord(registry), message) : message,
          ),
      ),
    );

  const handBack = (
    registry: AtomRegistry.AtomRegistry,
    { id, text }: PendingMessage,
    sent: ReadonlyArray<AttachedImage>,
    why: NotSent,
  ) =>
    Effect.gen(function* () {
      const { unsent } = yield* WindowClient;
      registry.set(
        pending,
        registry.get(pending).filter((message) => message.id !== id),
      );
      const returned = { text, images: keptImagesOf(sent) };
      const inTheBox = registry.get(attached);
      const together = withHandedBack(
        { text: registry.get(draft), images: keptImagesOf(inTheBox) },
        returned,
      );
      unsent.handBack(box, returned);
      registry.set(draft, together.text);
      registry.set(attached, [...inTheBox, ...sent]);
      registry.set(notSent, why);
    });

  const untilSaved = (registry: AtomRegistry.AtomRegistry, message: PendingMessage) =>
    AtomRegistry.toStream(registry, record).pipe(
      Stream.filter(
        (held) => AsyncResult.isSuccess(held) && unsavedOf(held.value, [message]).length === 0,
      ),
      Stream.runHead,
      Effect.as(undefined),
    );

  const send = Atom.keepAlive(
    runtime.fn(
      ({ chosen, queued }: Queueing, get) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const { unsent } = yield* WindowClient;
          const { client, connectionOpen } = yield* connection;
          const isOpen = yield* SubscriptionRef.get(connectionOpen);
          const text = get(draft);
          const sent = get(attached);
          const images = get(imagesToSend);
          const nothing = text.trim() === "" && sent.length === 0;
          if (nothing || Option.isNone(images)) {
            return;
          }
          if (!isOpen) {
            get.set(notSent, notReached);
            return;
          }
          const id = SessionItemId.make(globalThis.crypto.randomUUID());
          const message: PendingMessage = { id, text, images: images.value, queued };
          get.set(draft, "");
          get.set(attached, []);
          unsent.clear(box);
          get.set(attachedAtoms.refused, []);
          get.set(notSent, undefined);
          get.set(pending, [...get(pending), message]);
          const settled = askAgainOnceBack({
            ask: client.SendMessage({
              sessionId: box.sessionId,
              itemId: id,
              text,
              images: images.value.map((image) => image.id),
              queue: chosen,
            }),
            connectionOpen,
            onWaitOver: leaveUnanswered(registry, id),
          }).pipe(
            Effect.as(undefined),
            Effect.catchTags({
              NeverSent: () => Effect.succeed(notReached),
              Unanswered: () => leaveUnanswered(registry, id),
            }),
            Effect.catch((error) =>
              Effect.sync(() => notSentOf(error, openTurnOf(heldRecord(registry)))),
            ),
          );
          const why = yield* Effect.raceFirst(settled, untilSaved(registry, message));
          yield* why === undefined
            ? attachedAtoms.release(sent)
            : handBack(registry, message, sent, why);
        }),
      { concurrent: true },
    ),
  );

  return { pending, notSent, send };
};
