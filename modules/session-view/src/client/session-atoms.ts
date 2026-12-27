/**
 * The open Session as the session view holds it: the Session Record as the Host saved it,
 * the messages the user sent that the Host's copy has not yet replaced, and what the user
 * typed and did not send, both kept with their Session across a switch; and what the
 * user asks of it: sending a message, answering a Harness Request and stopping the running
 * Turn; and what the Session is set to, with changing it.
 */
import { followSession, sessionKey, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, SessionRef } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type {
  AnswerRefusal,
  RequestAnswer,
  SendRefusal,
  SettingsChange,
  SettingsRefusal,
} from "@dm-bench/core/shapes";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";

import type { PendingMessage } from "./shown-session.ts";

/**
 * Why a Client Request did not reach the Host: the Host refused the access, or it could not
 * be reached; in the words they were reported in.
 */
export type ConnectionFailure =
  | { readonly _tag: "AccessRefused"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/** Why a message was not sent: the Host refused it for a reason of its own, or it did not reach the Host. */
export type NotSent =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | ConnectionFailure;

/** Why an answer was not given: the Host refused it for a reason of its own, or it did not reach the Host. */
export type NotAnswered =
  | { readonly _tag: "Refused"; readonly reason: AnswerRefusal }
  | ConnectionFailure;

/** Why a change of what the Session is set to was not made: the Host refused it, or it did not reach the Host. */
export type NotChanged =
  | { readonly _tag: "Refused"; readonly reason: SettingsRefusal }
  | ConnectionFailure;

const unsaved = (record: HeldRecord | undefined, pending: ReadonlyArray<PendingMessage>) => {
  const savedIds = new Set<string>((record?.items ?? []).map((item) => item.id));
  return pending.filter((message) => !savedIds.has(message.id));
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

const connectionFailureOf = (failure: {
  readonly _tag: "AccessRefused" | "RpcClientError";
  readonly message: string;
}): ConnectionFailure =>
  failure._tag === "AccessRefused"
    ? { _tag: "AccessRefused", detail: failure.message }
    : { _tag: "NotReached", detail: failure.message };

const notSentOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly reason: SendRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotSent =>
  failure._tag === "SendRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const notAnsweredOf = (
  failure:
    | { readonly _tag: "AnswerRefused"; readonly reason: AnswerRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotAnswered =>
  failure._tag === "AnswerRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const notChangedOf = (
  failure:
    | { readonly _tag: "SettingsRefused"; readonly reason: SettingsRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotChanged =>
  failure._tag === "SettingsRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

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
  // What the user typed in the message box and did not send, kept for the page's life, not
  // across a reload.
  const draft = Atom.keepAlive(Atom.make(""));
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
  // Stops the Session's running Turn; when none runs, the Host does nothing. A second stop
  // does not cut off the first one on its way.
  const stop = Atom.keepAlive(
    runtime.fn(
      () =>
        Effect.flatMap(connection, ({ client }) =>
          client.StopTurn({ sessionId: ref.sessionId }).pipe(Effect.mapError(connectionFailureOf)),
        ),
      { concurrent: true },
    ),
  );
  // Answers a Harness Request of the Session, named by its Session Item.
  const answer = Atom.keepAlive(
    runtime.fn(
      (given: { readonly itemId: SessionItemId; readonly answer: RequestAnswer }) =>
        Effect.flatMap(connection, ({ client }) =>
          client
            .AnswerRequest({ sessionId: ref.sessionId, ...given })
            .pipe(Effect.mapError(notAnsweredOf)),
        ),
      { concurrent: true },
    ),
  );
  // What the Session is set to, with what the Harness Adapter declares, followed while the
  // Session is shown.
  const settings = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) =>
        client.OpenSessionSettings({ sessionId: ref.sessionId }),
      ),
    ),
  );
  // Changes what the Session is set to; the Session's settings show the change once it is
  // saved. Each change is carried to its end; a later one does not cut off an earlier one.
  const changeSettings = Atom.keepAlive(
    runtime.fn(
      (change: SettingsChange) =>
        Effect.flatMap(connection, ({ client }) =>
          client
            .ChangeSessionSettings({ sessionId: ref.sessionId, ...change })
            .pipe(Effect.mapError(notChangedOf)),
        ),
      { concurrent: true },
    ),
  );
  return { record, pending, draft, send, stop, answer, settings, changeSettings };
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
