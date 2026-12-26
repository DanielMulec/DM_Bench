/**
 * The open Session as the session view holds it: the Session Record as the Host saved it,
 * and the messages the user sent that the Host's copy has not yet replaced.
 */
import { followSession, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, SessionRef } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionItem } from "@dm-bench/core/shapes";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";

/** A message the user sent, shown at once under the id the Client made for it. */
export interface PendingMessage {
  readonly id: SessionItemId;
  readonly text: string;
}

/** Why a message was not sent: the Host refused it, or the Host could not be reached. */
export type NotSent =
  | { readonly _tag: "Refused"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/** What the session view shows: the Host's Session Items, then the messages still on their way. */
export type ShownItem =
  | { readonly _tag: "Saved"; readonly item: SessionItem }
  | { readonly _tag: "Pending"; readonly message: PendingMessage };

export const shownItems = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownItem> => {
  const saved = record?.items ?? [];
  const savedIds = new Set<string>(saved.map((item) => item.id));
  return [
    ...saved.map((item): ShownItem => ({ _tag: "Saved", item })),
    ...pending.flatMap((message): ReadonlyArray<ShownItem> =>
      savedIds.has(message.id) ? [] : [{ _tag: "Pending", message }],
    ),
  ];
};

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const makeFor = (runtime: Atom.AtomRuntime<WindowClient>, ref: SessionRef) => {
  // Followed while the Session is shown.
  const record = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) =>
        followSession(client.OpenSession({ sessionId: ref.sessionId })),
      ),
    ),
  );
  const pending = Atom.keepAlive(Atom.make<ReadonlyArray<PendingMessage>>([]));
  const send = Atom.keepAlive(
    runtime.fn((text: string, get) =>
      Effect.gen(function* () {
        const id = SessionItemId.make(globalThis.crypto.randomUUID());
        get.set(pending, [...get(pending), { id, text }]);
        const { client } = yield* connection;
        yield* client.SendMessage({ sessionId: ref.sessionId, itemId: id, text }).pipe(
          Effect.mapError((failure): NotSent =>
            failure._tag === "RpcClientError"
              ? { _tag: "NotReached", detail: failure.message }
              : { _tag: "Refused", detail: failure.message },
          ),
          Effect.tapError(() =>
            Effect.sync(() =>
              get.set(
                pending,
                get(pending).filter((message) => message.id !== id),
              ),
            ),
          ),
        );
      }),
    ),
  );
  return { record, pending, send };
};

export type SessionAtoms = ReturnType<typeof makeFor>;

/** The atoms of each Session, made once for the Window's runtime and kept for the page's life. */
export const makeSessionAtoms = (runtime: Atom.AtomRuntime<WindowClient>) => {
  const made = new Map<string, SessionAtoms>();
  return (ref: SessionRef): SessionAtoms => {
    const key = `${ref.hostId}/${ref.sessionId}`;
    const existing = made.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const atoms = makeFor(runtime, ref);
    made.set(key, atoms);
    return atoms;
  };
};
