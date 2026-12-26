/**
 * The open Session as the session view holds it: the Session Record as the Host saved it,
 * and the messages the user sent that the Host's copy has not yet replaced.
 */
import { followSession, sessionKey, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, SessionRef } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SendRefusal, SessionItem, Turn } from "@dm-bench/core/shapes";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";

/** A message the user sent, shown at once under the id the Client made for it. */
export interface PendingMessage {
  readonly id: SessionItemId;
  readonly text: string;
}

/**
 * Why a message was not sent: the Host refused it for a reason of its own or refused the
 * access, or the Host could not be reached; the last two in the words they were reported in.
 */
export type NotSent =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | { readonly _tag: "AccessRefused"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/**
 * What the session view shows: the Host's Session Items, each Turn that did not complete
 * after its last Session Item, then the messages still on their way.
 */
export type ShownItem =
  | { readonly _tag: "Saved"; readonly item: SessionItem }
  | { readonly _tag: "TurnEnd"; readonly turn: Turn }
  | { readonly _tag: "Pending"; readonly message: PendingMessage };

// The ends of a Turn the user has to be told about: it failed, or DM Bench's stop cut it.
const noticedEndReasons = new Set(["failed", "hostStopped"]);

const unsaved = (record: HeldRecord | undefined, pending: ReadonlyArray<PendingMessage>) => {
  const savedIds = new Set<string>((record?.items ?? []).map((item) => item.id));
  return pending.filter((message) => !savedIds.has(message.id));
};

export const shownItems = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownItem> => {
  const saved = record?.items ?? [];
  const lastOfTurn = new Map(saved.map((item) => [item.turnId, item.id]));
  const turnsWithNotice = new Map(
    (record?.turns ?? [])
      .filter((turn) => turn.end !== null && noticedEndReasons.has(turn.end.reason))
      .map((turn) => [turn.id, turn]),
  );
  return [
    ...saved.flatMap((item): ReadonlyArray<ShownItem> => {
      const turn = item.turnId === null ? undefined : turnsWithNotice.get(item.turnId);
      return turn !== undefined && lastOfTurn.get(item.turnId) === item.id
        ? [
            { _tag: "Saved", item },
            { _tag: "TurnEnd", turn },
          ]
        : [{ _tag: "Saved", item }];
    }),
    ...unsaved(record, pending).map((message): ShownItem => ({ _tag: "Pending", message })),
  ];
};

/**
 * Whether a Turn runs in the Session as the session view holds it, or a sent message is still
 * on its way to start one: then the message box does not send.
 */
export const turnRunning = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): boolean =>
  unsaved(record, pending).length > 0 || (record?.turns ?? []).some((turn) => turn.end === null);

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const notSentOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly reason: SendRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotSent => {
  switch (failure._tag) {
    case "SendRefused":
      return { _tag: "Refused", reason: failure.reason };
    case "AccessRefused":
      return { _tag: "AccessRefused", detail: failure.message };
    case "RpcClientError":
      return { _tag: "NotReached", detail: failure.message };
  }
};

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
  const forget = (id: SessionItemId, get: Atom.FnContext) =>
    Effect.sync(() =>
      get.set(
        pending,
        get(pending).filter((message) => message.id !== id),
      ),
    );
  const send = Atom.keepAlive(
    runtime.fn(
      (text: string, get) =>
        Effect.gen(function* () {
          const id = SessionItemId.make(globalThis.crypto.randomUUID());
          get.set(pending, [...get(pending), { id, text }]);
          const { client } = yield* connection;
          yield* client.SendMessage({ sessionId: ref.sessionId, itemId: id, text }).pipe(
            Effect.mapError(notSentOf),
            // A message that was not sent, or whose sending was cut off, is no longer shown.
            Effect.onError(() => forget(id, get)),
          );
        }),
      // Each message is sent to its end; a later one does not cut off an earlier one.
      { concurrent: true },
    ),
  );
  return { record, pending, send };
};

export type SessionAtoms = ReturnType<typeof makeFor>;

/** The atoms of each Session, made once for the Window's runtime and kept for the page's life. */
export const makeSessionAtoms = (runtime: Atom.AtomRuntime<WindowClient>) => {
  const made = new Map<string, SessionAtoms>();
  return (ref: SessionRef): SessionAtoms => {
    const key = sessionKey(ref);
    const existing = made.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const atoms = makeFor(runtime, ref);
    made.set(key, atoms);
    return atoms;
  };
};
